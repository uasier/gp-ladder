"""Run on an authorized self-hosted server after the mirror's TLS upstream is healthy.

Extends an existing shared Nginx ingress in place. Configure via env vars:
  GP_MIRROR_DOMAIN       e.g. mirror.example.com (required)
  GP_INGRESS_DIR         directory containing sni-nginx.conf and nginx.conf
  GP_INGRESS_CONTAINERS  comma-separated Docker container names to test/reload
"""
from pathlib import Path
from datetime import datetime, timezone
import os
import re
import subprocess

DOMAIN = os.environ.get('GP_MIRROR_DOMAIN', '').strip()
if not DOMAIN or not re.fullmatch(r'[A-Za-z0-9.-]+', DOMAIN):
    raise RuntimeError('Set GP_MIRROR_DOMAIN to a valid hostname before running')

INGRESS_DIR = Path(os.environ.get('GP_INGRESS_DIR', '/opt/edge-proxy'))
CONTAINERS = [
    c.strip()
    for c in os.environ.get('GP_INGRESS_CONTAINERS', 'edge-sni,edge-http').split(',')
    if c.strip()
]
DOMAIN_RE = re.compile(rf'(?<![A-Za-z0-9.-]){re.escape(DOMAIN)}(?![A-Za-z0-9.-])')

sni_path = INGRESS_DIR / 'sni-nginx.conf'
http_path = INGRESS_DIR / 'nginx.conf'
originals = {
    sni_path: sni_path.read_text(encoding='utf-8'),
    http_path: http_path.read_text(encoding='utf-8'),
}
sni, http = originals[sni_path], originals[http_path]

sni_line = f'    {DOMAIN} 127.0.0.1:40501;'
if not DOMAIN_RE.search(sni):
    anchor = '  map $ssl_preread_server_name $sni_upstream {\n'
    if sni.count(anchor) != 1:
        raise RuntimeError('Unexpected SNI map; no files changed')
    sni = sni.replace(anchor, anchor + sni_line + '\n', 1)
elif sni_line not in sni:
    raise RuntimeError(f'A different {DOMAIN} SNI route already exists; no files changed')

marker = '  # BEGIN gp-website\n'
http_block = f'''  # BEGIN gp-website
  server {{
    listen 80;
    server_name {DOMAIN};
    return 308 https://{DOMAIN}$request_uri;
  }}
  # END gp-website
'''
if marker not in http:
    if DOMAIN_RE.search(http) or not http.endswith('\n}\n'):
        raise RuntimeError('Unexpected HTTP config or existing domain; no files changed')
    http = http[:-2] + '\n' + http_block + '}\n'
elif http_block not in http:
    raise RuntimeError('A different website HTTP route exists; no files changed')

if sni == originals[sni_path] and http == originals[http_path]:
    print('Website ingress already configured')
    raise SystemExit(0)

backups_root = Path('/opt/gp-website/backups')
backups_root.mkdir(parents=True, mode=0o700, exist_ok=True)
os.chmod(backups_root, 0o700)
backup = backups_root / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
backup.mkdir(mode=0o700)
for path, content in originals.items():
    saved = backup / path.name
    fd = os.open(saved, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(content)

def write_in_place(target: Path, content: str) -> None:
    """Write in place to preserve the existing inode for Docker single-file bind mounts."""
    data = content.encode('utf-8')
    fd = os.open(target, os.O_WRONLY)
    try:
        os.lseek(fd, 0, os.SEEK_SET)
        view = memoryview(data)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.ftruncate(fd, len(data))
        os.fsync(fd)
    finally:
        os.close(fd)

def nginx_one(container, args):
    subprocess.run(['docker', 'exec', container, 'nginx', *args], check=True, timeout=15)

def nginx(args):
    for container in CONTAINERS:
        nginx_one(container, args)

reloaded = False
try:
    write_in_place(sni_path, sni)
    write_in_place(http_path, http)
    nginx(['-t'])
    reloaded = True
    nginx(['-s', 'reload'])
except Exception:
    for path, content in originals.items():
        try:
            write_in_place(path, content)
        except Exception as restore_err:
            print(f'WARNING: failed to restore {path}: {restore_err}')
    rollback_errors = []
    for container in CONTAINERS:
        try:
            nginx_one(container, ['-t'])
            if reloaded:
                nginx_one(container, ['-s', 'reload'])
        except Exception as rollback_err:
            rollback_errors.append(f'{container}: {rollback_err}')
    if rollback_errors:
        print(f"WARNING: rollback issue: {'; '.join(rollback_errors)}")
    raise
print(f'Website ingress active; original configs saved privately in {backup}')
