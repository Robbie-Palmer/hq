pkgs:
let
  miseArchive = pkgs.fetchurl {
    url = "https://github.com/jdx/mise/releases/download/v2026.10.0/mise-v2026.10.0-linux-x64.tar.zst";
    sha256 = "81bf5ee4a5bd4eceab0bce49d0e12cbc79128de31f0ce44369441958c587b1cb";
  };
  financeMise = pkgs.runCommand "finance-mise" {
    nativeBuildInputs = [ pkgs.zstd ];
  } "tar -xf ${miseArchive} && install -Dm755 mise/bin/mise $out/bin/mise";
  archive = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@pnpm/exe.linux-x64/-/exe.linux-x64-12.8.1.tgz";
    hash = "sha512-8bDZ0lZlCdi2rvnFul7EYgcC7zKeWSe76y8JV2oXobaS8p9i9d6PSf6LgLtTM0fI7R9Oh4eLCbveXyNDMmvZ+g==";
  };
  financePnpm = pkgs.runCommand "finance-pnpm" { } "tar -xzf ${archive} && install -Dm755 package/pnpm $out/bin/pnpm";
  libraries = with pkgs; [
    stdenv.cc.cc.lib
    glibc
    zlib
    openssl
  ];
in
pkgs.dockerTools.buildLayeredImage {
  name = "finance-tools";
  contents = [
    (pkgs.buildEnv {
      name = "finance-path";
      paths = with pkgs; [
        bashInteractive coreutils cacert findutils gawk git gnugrep gnused
        gnutar gzip financeMise nodejs_24 financePnpm postgresql_17 procps python3 util-linux
      ];
      pathsToLink = [ "/bin" ];
    })
    pkgs.dockerTools.usrBinEnv
    pkgs.dockerTools.binSh
  ];
  extraCommands = "bash ${./filesystem.sh} ${pkgs.glibc}";
  fakeRootCommands = "chown 1000:1000 tmp work";
  config = {
    User = "1000:1000";
    WorkingDir = "/work";
    Env = [
      "PATH=/bin:/usr/bin"
      "HOME=/tmp/home"
      "CI=true"
      "HUSKY=0"
      "NEXT_TELEMETRY_DISABLED=1"
      "MISE_EXPERIMENTAL=1"
      "MISE_AUTO_INSTALL=0"
      "MISE_TRUSTED_CONFIG_PATHS=/tmp/work"
      "MISE_DISABLE_TOOLS=node,github:pnpm/pnpm"
      "LD_LIBRARY_PATH=${pkgs.lib.makeLibraryPath libraries}"
      "SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
    ];
  };
}
