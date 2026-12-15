"""Build the production image through the cloud environment's trusted proxy."""
import os
import socket
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[1]
args = ["docker", "build", "--network=host"]
hosts = set()
for key in ("HTTP_PROXY", "HTTPS_PROXY"):
    if os.environ.get(key):
        args.extend(["--build-arg", key])
        hosts.add(urlsplit(os.environ[key]).hostname)
if os.environ.get("NO_PROXY"):
    args.extend(["--build-arg", "NO_PROXY"])
# BuildKit does not inherit this machine's proxy entry in /etc/hosts.
for host in sorted(hosts):
    args.extend(["--add-host", f"{host}:{socket.gethostbyname(host)}"])
certificate = os.environ.get("NODE_EXTRA_CA_CERTS")
if certificate:
    if not Path(certificate).is_file():
        raise SystemExit("Le certificat de confiance configuré est introuvable.")
    args.extend(["--secret", f"id=build_ca,src={certificate}"])
# Keep the previous local tag available for existing build consumers.
args.extend(["-t", "cahier-de-corpus:local", "-t", "cahier-de-corpus:local", "."])
environment = dict(os.environ)
environment.setdefault("DOCKER_CONFIG", "/workspace/.cache/docker")
raise SystemExit(subprocess.run(args, cwd=root, env=environment).returncode)
