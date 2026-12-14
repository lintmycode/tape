#!/bin/sh
# Makes the HTTPS certificate for the dev server (dev/serve.js).
#
# Why: Safari only gives a page the microphone over HTTPS (localhost is the one
# exception, and the iPad is not localhost). So the iPad needs to reach this
# Mac over HTTPS with a certificate it trusts.
#
# How: a private certificate authority (CA) that exists only in .certs/, and a
# server certificate signed by it. The CA is installed and trusted on the iPad
# by hand, once. It is NOT added to this Mac's trust store.
#
# Re-run when the Mac's IP address changes: the CA is kept, so the iPad keeps
# trusting it; only the server certificate is reissued.
set -e
cd "$(dirname "$0")/.."

D=.certs
mkdir -p "$D"
chmod 700 "$D"

IP=$(ipconfig getifaddr en0 || true)
NAME="$(scutil --get LocalHostName).local"
if [ -z "$IP" ]; then
  echo "No IP address on en0: is Wi-Fi on?" >&2
  exit 1
fi

if [ ! -f "$D/ca.key" ]; then
  cat > "$D/ca.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no
[dn]
CN = tape dev CA
[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EOF
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 \
    -config "$D/ca.cnf" -keyout "$D/ca.key" -out "$D/ca.crt" 2>/dev/null
  echo "New CA created: it must be installed on the iPad (see CLAUDE.md)."
fi

# iOS refuses certificates without subjectAltName, and newer versions refuse
# ones valid for more than about 2 years, so: SAN always, 397 days.
cat > "$D/dev.ext" <<EOF
subjectAltName = IP:$IP, DNS:$NAME, DNS:localhost, IP:127.0.0.1
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
EOF
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=tape dev" \
  -keyout "$D/dev.key" -out "$D/dev.csr" 2>/dev/null
openssl x509 -req -sha256 -days 397 -in "$D/dev.csr" \
  -CA "$D/ca.crt" -CAkey "$D/ca.key" -CAcreateserial \
  -extfile "$D/dev.ext" -out "$D/dev.crt" 2>/dev/null
chmod 600 "$D"/*.key

echo "Certificate issued for $IP and $NAME"
