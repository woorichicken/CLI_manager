// climanager-resources — what every program on this Mac uses, one block of lines per tick, for the System Monitor's
// history (docs/decisions/0038). Reads only; it ends when its stdin closes (the app went away).
//
//   climanager-resources watch [--tick-ms 15000] [--others-every 4] [--footprint-every 40]
//
// Lines, tab separated:
//   N pid start path             a process seen for the first time, or now another program (its executable; never its arguments)
//   T epochMs cpuPermille memTotal demand used compressed swapUsed swapTotal pressure diskFree diskTotal cores bootEpochS ownCpuMs
//   P pid ppid start cpuMs reapedMs footprintKB            this user's process
//   O pid ppid cpuMs residentKB                            another user's: macOS gives its footprint to setuid tools only
//   F pid footprintKB                                      another user's footprint, from top
//   E o|- f|-                                              end of the tick: which of O and F it carried
import Darwin
import Foundation

struct Options {
    var tickMs = 15_000
    var othersEvery = 4
    var footprintEvery = 40
}

func options() -> Options? {
    var parsed = Options()
    let args = Array(CommandLine.arguments.dropFirst())
    guard args.first == "watch", args.count % 2 == 1 else { return nil }
    for index in stride(from: 1, to: args.count, by: 2) {
        guard let value = Int(args[index + 1]), value > 0 else { return nil }
        switch args[index] {
        case "--tick-ms": parsed.tickMs = max(value, 200)
        case "--others-every": parsed.othersEvery = value
        case "--footprint-every": parsed.footprintEvery = value
        default: return nil
        }
    }
    return parsed
}

guard let opts = options() else {
    FileHandle.standardError.write("usage: climanager-resources watch [--tick-ms n] [--others-every n] [--footprint-every n]\n".data(using: .utf8)!)
    exit(2)
}

let myUid = getuid()
let host = mach_host_self()
var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
/// rusage_info times are in mach ticks (24 MHz on Apple silicon), not nanoseconds.
func machToMs(_ ticks: UInt64) -> UInt64 { ticks / 1_000_000 * UInt64(timebase.numer) / UInt64(timebase.denom) + (ticks % 1_000_000) * UInt64(timebase.numer) / UInt64(timebase.denom) / 1_000_000 }

func sysctlValue<T>(_ name: String, _ initial: T) -> T {
    var value = initial
    var size = MemoryLayout<T>.size
    return sysctlbyname(name, &value, &size, nil, 0) == 0 ? value : initial
}

let memTotal = sysctlValue("hw.memsize", UInt64(0))
let cores = sysctlValue("hw.logicalcpu", Int32(1))
var pageSize = vm_size_t(0)
host_page_size(host, &pageSize)
let dataVolume = access("/System/Volumes/Data", F_OK) == 0 ? "/System/Volumes/Data" : "/"

func cpuTicks() -> (busy: UInt64, all: UInt64) {
    var info = host_cpu_load_info()
    var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics(host, HOST_CPU_LOAD_INFO, $0, &count) }
    }
    guard result == KERN_SUCCESS else { return (0, 0) }
    let user = UInt64(info.cpu_ticks.0), system = UInt64(info.cpu_ticks.1), idle = UInt64(info.cpu_ticks.2), nice = UInt64(info.cpu_ticks.3)
    return (user + system + nice, user + system + nice + idle)
}

func memory() -> (demand: UInt64, used: UInt64, compressed: UInt64) {
    var info = vm_statistics64()
    var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(host, HOST_VM_INFO64, $0, &count) }
    }
    guard result == KERN_SUCCESS else { return (0, 0, 0) }
    let page = UInt64(pageSize)
    let programs = UInt64(info.internal_page_count) - min(UInt64(info.internal_page_count), UInt64(info.purgeable_count))
    let wired = UInt64(info.wire_count)
    let compressor = UInt64(info.compressor_page_count)
    // pages the compressor stands for, on disk or not: what programs hold beyond the pages that are in memory as they are
    let stoodFor = UInt64(info.total_uncompressed_pages_in_compressor)
    return ((programs + wired + stoodFor) * page, (programs + wired + compressor) * page, compressor * page)
}

func ownCpuMs() -> Int {
    var total = 0
    for who in [RUSAGE_SELF, RUSAGE_CHILDREN] {
        var usage = rusage()
        getrusage(who, &usage)
        total += (usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000 + Int(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1000
    }
    return total
}

/// A tool's output; "" when it cannot run or is still going after `seconds` (a Mac in trouble must not stop the ticks).
func output(_ tool: String, _ arguments: [String], within seconds: Double = 10) -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: tool)
    process.arguments = arguments
    let pipe = Pipe()
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return "" }
    let overdue = DispatchWorkItem { process.terminate() }
    DispatchQueue.global().asyncAfter(deadline: .now() + seconds, execute: overdue)
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    overdue.cancel()
    return process.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : ""
}

/// «120:07.73» → ms
func psTimeMs(_ text: Substring) -> UInt64 {
    var seconds = 0.0
    for part in text.split(separator: ":") { seconds = seconds * 60 + (Double(part) ?? 0) }
    return UInt64(seconds * 1000)
}

/// «7665M», «254M+», «1.2G» → KB
func topSizeKB(_ text: Substring) -> UInt64? {
    let trimmed = text.trimmingCharacters(in: CharacterSet(charactersIn: "+-"))
    guard let unit = trimmed.last, let value = Double(trimmed.dropLast()) else { return nil }
    switch unit {
    case "B": return UInt64(value / 1024)
    case "K": return UInt64(value)
    case "M": return UInt64(value * 1024)
    case "G": return UInt64(value * 1024 * 1024)
    case "T": return UInt64(value * 1024 * 1024 * 1024)
    default: return nil
    }
}

func processPath(_ pid: pid_t, _ fallback: String) -> String {
    var buffer = [CChar](repeating: 0, count: 4096)
    let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
    let path = length > 0 ? String(cString: buffer) : fallback
    return path.components(separatedBy: .controlCharacters).joined(separator: " ")
}

func commName<T>(_ tuple: T) -> String {
    withUnsafeBytes(of: tuple) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
}

/// `comm` changes when a process becomes another program (exec): its path is sent again then.
struct Seen { var start: UInt64; var tick: Int; var comm: String }
var named: [pid_t: Seen] = [:]
var ticks = 0
var lastCpu = cpuTicks()

func tick() {
    let wantsOthers = ticks % opts.othersEvery == 0
    let wantsFootprints = ticks % opts.footprintEvery == 0
    var out = ""
    out.reserveCapacity(65_536)

    func name(_ pid: pid_t, _ start: UInt64, _ comm: String) {
        if let seen = named[pid], seen.start == start, seen.comm == comm { named[pid]!.tick = ticks; return }
        named[pid] = Seen(start: start, tick: ticks, comm: comm)
        out += "N\t\(pid)\t\(start)\t\(processPath(pid, comm))\n"
    }

    let capacity = Int(proc_listallpids(nil, 0)) + 128
    var pids = [pid_t](repeating: 0, count: capacity)
    let count = Int(proc_listallpids(&pids, Int32(capacity * MemoryLayout<pid_t>.size)))
    var lines = ""
    lines.reserveCapacity(65_536)
    for pid in pids.prefix(max(0, count)) where pid > 0 {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_uid == myUid else { continue }
        var usage = rusage_info_v4()
        let result = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
        }
        guard result == 0 else { continue }
        let start = info.pbi_start_tvsec * 1000 + info.pbi_start_tvusec / 1000
        name(pid, start, commName(info.pbi_comm))
        lines += "P\t\(pid)\t\(info.pbi_ppid)\t\(start)\t\(machToMs(usage.ri_user_time + usage.ri_system_time))\t\(machToMs(usage.ri_child_user_time + usage.ri_child_system_time))\t\(usage.ri_phys_footprint / 1024)\n"
    }

    if wantsOthers {
        for row in output("/bin/ps", ["-axo", "pid=,ppid=,uid=,rss=,time="]).split(separator: "\n") {
            let parts = row.split(separator: " ")
            guard parts.count == 5, let pid = pid_t(parts[0]), let uid = UInt32(parts[2]), uid != myUid else { continue }
            var short = proc_bsdshortinfo()
            let size = Int32(MemoryLayout<proc_bsdshortinfo>.size)
            let known = proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &short, size) == size
            guard known else { continue }
            name(pid, 0, commName(short.pbsi_comm))
            lines += "O\t\(pid)\t\(parts[1])\t\(psTimeMs(parts[4]))\t\(parts[3])\n"
        }
    }
    if wantsFootprints {
        for row in output("/usr/bin/top", ["-l", "1", "-F", "-R", "-S", "-stats", "pid,mem"]).split(separator: "\n") {
            let parts = row.split(separator: " ")
            guard parts.count == 2, let pid = pid_t(parts[0]), named[pid]?.start == 0, let size = topSizeKB(parts[1]) else { continue }
            lines += "F\t\(pid)\t\(size)\n"
        }
    }

    let cpu = cpuTicks()
    let all = cpu.all &- lastCpu.all
    let permille = all > 0 && cpu.all > lastCpu.all ? (cpu.busy &- lastCpu.busy) * 1000 / all : 0
    lastCpu = cpu
    let mem = memory()
    let swap = sysctlValue("vm.swapusage", xsw_usage())
    let pressure = sysctlValue("kern.memorystatus_vm_pressure_level", Int32(0))
    let boot = sysctlValue("kern.boottime", timeval())
    var disk = statfs()
    statfs(dataVolume, &disk)
    var now = timeval()
    gettimeofday(&now, nil)
    let epochMs = Int64(now.tv_sec) * 1000 + Int64(now.tv_usec) / 1000
    let block = UInt64(disk.f_bsize)
    out += "T\t\(epochMs)\t\(permille)\t\(memTotal)\t\(mem.demand)\t\(mem.used)\t\(mem.compressed)\t\(swap.xsu_used)\t\(swap.xsu_total)\t\(pressure)\t\(UInt64(disk.f_bavail) * block)\t\(UInt64(disk.f_blocks) * block)\t\(cores)\t\(boot.tv_sec)\t\(ownCpuMs())\n"
    out += lines
    out += "E\t\(wantsOthers ? "o" : "-")\t\(wantsFootprints ? "f" : "-")\n"
    FileHandle.standardOutput.write(out.data(using: .utf8)!)

    if wantsOthers { named = named.filter { $0.value.tick == ticks || ($0.value.start == 0 && ticks - $0.value.tick < opts.othersEvery * 2) } }
    ticks += 1
}

signal(SIGPIPE, SIG_DFL)
setpriority(PRIO_PROCESS, 0, 5)

let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
input.setEventHandler {
    var byte = [UInt8](repeating: 0, count: 256)
    if read(STDIN_FILENO, &byte, byte.count) <= 0 { exit(0) }
}
input.resume()

let timer = DispatchSource.makeTimerSource(queue: .main)
timer.schedule(deadline: .now(), repeating: .milliseconds(opts.tickMs), leeway: .milliseconds(opts.tickMs / 20))
timer.setEventHandler { tick() }
timer.resume()
dispatchMain()
