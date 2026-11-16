"""Decode a Cortex session log (session.v4.jsonl.zstd, several zstd frames) and summarise it.
Usage: python sessionlog.py [--lane N | --home DIR] [--events] [--type PREFIX] [--json] [path]
  default path: the newest session log under the lane's home (lane 1 = ./home, lanes 2 to 4 = ./lanes/<n>/home)
  --events       one line per record (type + first 120 chars)
  --type PREFIX  only records whose type starts with PREFIX (e.g. plugin:aidlc/run); implies --events
  --json         with --type: print the matching records as one JSON array (for scenario scripts)
Prints model/provider/api seen on the wire. Never prints credentials (the log holds none; headers are not logged)."""
import glob, json, os, re, sys
import zstandard

argv = sys.argv[1:]
def take(name):
    if name in argv:
        i = argv.index(name); v = argv[i + 1] if i + 1 < len(argv) else None; del argv[i:i + 2]; return v
    return None
def flag(name):
    if name in argv: argv.remove(name); return True
    return False
root = os.path.dirname(os.path.abspath(__file__))
lane = take('--lane'); home = take('--home'); prefix = take('--type'); as_json = flag('--json'); events = flag('--events') or prefix is not None
if not home:
    lanes = json.load(open(os.path.join(root, 'lanes.json'), encoding='utf-8'))['lanes']
    home = os.path.join(root, lanes[str(lane or 1)]['root'], 'home')
if argv:
    path = argv[0]
else:
    logs = glob.glob(os.path.join(home, 'sessions', '**', '*.zstd'), recursive=True)
    if not logs:
        # a home that no server has written to yet, or the wrong lane or folder: say so instead of a bare max() error
        print('no session log under ' + home + ' (start a session on this lane first, or pass --lane N, --home DIR or a log path)', file=sys.stderr)
        sys.exit(1)
    path = max(logs, key=os.path.getmtime)
text = zstandard.ZstdDecompressor().stream_reader(open(path, 'rb')).read().decode('utf-8', 'replace')
rows = []
for line in text.splitlines():
    try: rows.append(json.loads(line))
    except Exception: continue
if as_json and prefix:
    print(json.dumps([o for o in rows if str(o.get('type', '')).startswith(prefix)]))
    sys.exit(0)
print(path.replace(root, '.'), len(text.splitlines()), 'records')
for m in sorted(set(re.findall(r'"(?:provider|model|api)":"[^"]+"', text))): print(' ', m)
if events:
    for line in text.splitlines():
        try: o = json.loads(line)
        except Exception: continue
        if prefix and not str(o.get('type', '')).startswith(prefix): continue
        print(o.get('type'), line[:120].replace('\n', ' '))
