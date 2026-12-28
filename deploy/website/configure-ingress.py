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

def nginx(args, continue_on_error=False):
    errors = []
    for container in CONTAINERS:
        try:
            subprocess.run(['docker', 'exec', container, 'nginx', *args], check=True, timeout=15)
        except Exception as exc:
            if not continue_on_error:
                raise
            errors.append((container, exc))
    if errors:
        detail = '; '.join(f'{c}: {e}' for c, e in errors)
        raise RuntimeError(f'nginx {args} failed during rollback: {detail}')

reloaded = False
try:
    sni_path.write_text(sni, encoding='utf-8')
    http_path.write_text(http, encoding='utf-8')
    nginx(['-t'])
    reloaded = True
    nginx(['-s', 'reload'])
except Exception:
    for path, content in originals.items():
        path.write_text(content, encoding='utf-8')
    try:
        nginx(['-t'], continue_on_error=True)
        if reloaded:
            nginx(['-s', 'reload'], continue_on_error=True)
    except Exception as rollback_err:
        print(f'WARNING: rollback issue: {rollback_err}')
    raise
print(f'Website ingress active; original configs saved privately in {backup}')
