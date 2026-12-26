set -eu
mkdir -p etc tmp work lib64
chmod 0700 tmp work
ln -s "$1/lib/ld-linux-x86-64.so.2" lib64/
echo 'finance:x:1000:1000:Finance:/tmp/home:/bin/sh' > etc/passwd
echo 'finance:x:1000:' > etc/group
