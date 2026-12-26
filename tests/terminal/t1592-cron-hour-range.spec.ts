import { expect, test } from '@playwright/test'
import { describeSchedule, nextRun, parseCron } from '../../src/shared/cron'

test('the stated hours cover exactly the daily runs, including an uneven end', () => {
    expect(describeSchedule('37 10-22/2 * * *')).toBe('Every 2 hours, 10:37–22:37')
    expect(describeSchedule('0 9-17 * * *')).toBe('Every hour, 09:00–17:00')
    for (const range of ['10-22/2', '9-17', '0-23/5', '7-19/7', '05-09/2', '11-12/4', '0-0']) {
        const text = `37 ${range} * * *`
        const parsed = parseCron(text)
        if (!parsed.ok) throw new Error(parsed.message)
        const start = new Date(2026, 11, 21).getTime()
        const end = new Date(2026, 11, 22).getTime()
        const times: string[] = []
        for (let t = nextRun(parsed.schedule, start - 1); t && t < end; t = nextRun(parsed.schedule, t)) {
            times.push(new Date(t).toTimeString().slice(0, 5))
        }
        const pace = Number(range.split('/')[1] ?? 1)
        const words = pace === 1 ? 'Every hour' : `Every ${pace} hours`
        expect(describeSchedule(text)).toBe(times.length === 1 ? `Every day at ${times[0]}` : `${words}, ${times[0]}–${times.at(-1)}`)
        for (let i = 1; i < times.length; i++) expect(parseInt(times[i]) - parseInt(times[i - 1])).toBe(pace)
    }
    for (const text of ['5 9-15/2 * * 1', '*/10 9-18 * * *', '7 0-6,9-11 * * *']) expect(describeSchedule(text)).toBe(`Cron ${text}`)
})
