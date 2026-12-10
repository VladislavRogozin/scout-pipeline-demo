from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
import json
import os
import socket
import subprocess
import sys
import time

server = Path('/opt/forza-pipeline/server.mjs')


def read(url, payload=None):
    if payload is None:
        request = Request(url)
    else:
        request = Request(url, json.dumps(payload).encode(),
                          {'Content-Type': 'application/json'}, method='PUT')
    with urlopen(request, timeout=2) as response:
        return response.read()


def wait_for_api(url):
    for _ in range(30):
        try:
            return json.loads(read(url))
        except OSError:
            time.sleep(0.15)
    raise RuntimeError('API did not respond')


assert b'<!doctype html>' in read('http://127.0.0.1:18700/').lower()
assert isinstance(wait_for_api('http://127.0.0.1:18700/api/records'), list)

with TemporaryDirectory(prefix='forza-smoke-') as state:
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    env = dict(os.environ, SCOUT_PORT=str(port), SCOUT_DATA_FILE=f'{state}/records.json')
    endpoint = f'http://127.0.0.1:{port}/api/records'

    def start():
        return subprocess.Popen([sys.argv[1], str(server)], env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    row = dict(id='smoke', rev=0, status='review', name='Test startup', sector='Demo',
               mandate='Example', description='Synthetic verification record', next='',
               sources=[dict(title='Example', claim='Mock source', date='2026-12-10',
                             url='https://example.com/', proof='pending')])
    process = start()
    try:
        assert wait_for_api(endpoint) == []
        assert json.loads(read(endpoint + '/smoke', row))['rev'] == 1
    finally:
        process.terminate()
        process.wait(timeout=5)
    process = start()
    try:
        saved = wait_for_api(endpoint)[0]
        assert saved['status'] == 'review' and saved['sources'][0]['proof'] == 'pending'
    finally:
        process.terminate()
        process.wait(timeout=5)

print('PASS: live app and API; record and source persisted after restart')
