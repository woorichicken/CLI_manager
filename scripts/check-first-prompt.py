#!/usr/bin/env python3
"""Does the installed agent still take a first prompt with its start command (decision 0033)?

Runs the real `claude` and `codex` in a pty, with empty config folders and a stand-in for the model on 127.0.0.1: no
login, no tokens, nothing of the person's config read or written. About 15 seconds. Exit 0 when each installed agent
submitted the prompt once, unchanged, and still reads the keyboard; 1 otherwise.
"""
import http.server, json, os, pty, select, shutil, signal, subprocess, sys, tempfile, threading, time

PROMPT = 'FIRST "double" \'single\' $HOME `touch RAN1` $(touch RAN2)\nsecond line'
TYPED = 'TYPED after the first'
FORMS = {'claude': "claude < '{file}'", 'codex': "codex -- \"$(cat '{file}')\""}
RUN_SECONDS = 14
TYPE_AT, ENTER_AT = 8.0, 8.8
heard = {'claude': [], 'codex': []}


class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_GET(self): self.reply('application/json', b'{"data":[],"models":[]}')
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))) or b'{}')
        claude = self.path.split('?')[0].endswith('/messages')
        if not claude and not self.path.endswith('/responses'): return self.reply('application/json', b'{"input_tokens":1}')
        turns = body.get('messages' if claude else 'input', [])
        words = [p.get('text', '') for t in turns if isinstance(t, dict) and t.get('role') == 'user'
                 for p in ([{'text': t['content']}] if isinstance(t['content'], str) else t['content'])]
        if body.get('tools') and words: heard['claude' if claude else 'codex'].append(words[-1])
        if claude:
            events = [{'type': 'message_start', 'message': {'id': 'm', 'type': 'message', 'role': 'assistant', 'model': 'm', 'content': [], 'usage': {'input_tokens': 1, 'output_tokens': 1}}},
                      {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}},
                      {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': 'OK'}},
                      {'type': 'content_block_stop', 'index': 0},
                      {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 1}}, {'type': 'message_stop'}]
        else:
            item = {'type': 'message', 'id': 'i', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': 'OK', 'annotations': []}]}
            events = [{'type': 'response.created', 'response': {'id': 'r'}}, {'type': 'response.output_item.done', 'output_index': 0, 'item': item},
                      {'type': 'response.completed', 'response': {'id': 'r', 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2}}}]
        self.reply('text/event-stream', b''.join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode() for e in events))
    def reply(self, kind, data):
        self.send_response(200)
        self.send_header('content-type', kind)
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def run(agent, root, port):
    home, work, prompt = (os.path.join(root, agent, name) for name in ('home', 'work', 'prompt.txt'))
    os.makedirs(home); os.makedirs(work)
    with open(prompt, 'w') as file: file.write(PROMPT)
    with open(home + '/.claude.json', 'w') as file:
        json.dump({'hasCompletedOnboarding': True, 'projects': {os.path.realpath(work): {'hasTrustDialogAccepted': True}}}, file)
    with open(home + '/config.toml', 'w') as file:
        file.write(f'model = "m"\nmodel_provider = "m"\ncheck_for_update_on_startup = false\n[model_providers.m]\nname = "m"\n'
                   f'base_url = "http://127.0.0.1:{port}/v1"\nwire_api = "responses"\n[projects."{os.path.realpath(work)}"]\ntrust_level = "trusted"\n')
    env = {'PATH': os.environ['PATH'], 'HOME': home, 'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8', 'CLAUDE_CONFIG_DIR': home, 'CODEX_HOME': home,
           'ANTHROPIC_BASE_URL': f'http://127.0.0.1:{port}', 'ANTHROPIC_AUTH_TOKEN': 'none', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1', 'DISABLE_AUTOUPDATER': '1'}
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(work)
        os.execve('/bin/zsh', ['zsh', '-c', FORMS[agent].format(file=prompt)], env)
    began, steps = time.time(), [(TYPE_AT, TYPED), (ENTER_AT, '\r')]
    while time.time() - began < RUN_SECONDS:
        if steps and time.time() - began >= steps[0][0]: os.write(fd, steps.pop(0)[1].encode())
        if select.select([fd], [], [], 0.1)[0]:
            try: os.read(fd, 65536)
            except OSError: break
    try: os.killpg(pid, signal.SIGKILL)
    except OSError: pass
    said = heard[agent]
    ran = [name for name in os.listdir(work) if name.startswith('RAN')]
    good = said == [PROMPT, TYPED] and not ran
    version = subprocess.run([agent, '--version'], capture_output=True, text=True).stdout.strip()
    print(f"{'OK  ' if good else 'FAIL'} {agent} ({version}): " + ('took the prompt once, unchanged, then the keyboard' if good else f'heard {said!r}, ran {ran}'))
    return good


root = os.path.realpath(tempfile.mkdtemp(prefix='climanger-first-prompt-'))
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Model)
threading.Thread(target=server.serve_forever, daemon=True).start()
agents = [agent for agent in (sys.argv[1:] or FORMS) if shutil.which(agent)]
results = {}
threads = [threading.Thread(target=lambda a=agent: results.__setitem__(a, run(a, root, server.server_port))) for agent in agents]
for thread in threads: thread.start()
for thread in threads: thread.join()
for line in subprocess.run(['ps', '-axo', 'pid=,args='], capture_output=True, text=True).stdout.splitlines():
    # codex leaves a server of its own running per CODEX_HOME
    number, command = line.split(None, 1)
    if command.startswith(root): os.kill(int(number), signal.SIGTERM)
time.sleep(0.5)
shutil.rmtree(root, ignore_errors=True)
sys.exit(0 if agents and all(results.get(agent) for agent in agents) else 1)
