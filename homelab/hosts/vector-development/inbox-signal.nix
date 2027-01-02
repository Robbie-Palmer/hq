{ config, pkgs, ... }:

let
  operator = config.homelab.hostLifecycle.operator;
  credentials = "/var/lib/vector-inbox-signal";
in
{
  # K3s mounts only this root-owned directory. Never put credentials here.
  systemd.tmpfiles.rules = [ "d /run/vector-inbox-signal 0755 root root - -" ];

  systemd.sockets.vector-inbox-signal = {
    description = "Accept INBOX count requests from the Vector T3 workspace";
    wantedBy = [ "sockets.target" ];
    socketConfig = {
      ListenStream = "/run/vector-inbox-signal/status.sock";
      DirectoryMode = "0755";
      SocketGroup = "t3code";
      SocketMode = "0660";
      Accept = true;
      MaxConnections = 1;
      RemoveOnStop = true;
    };
  };

  systemd.services."vector-inbox-signal@" = {
    description = "Read aggregate INBOX counts through the local Proton Bridge";
    path = [ pkgs.curl ];
    unitConfig.CollectMode = "inactive-or-failed";
    serviceConfig = {
      User = operator.name;
      ExecStart = "${pkgs.nodejs_24}/bin/node ${./scripts/inbox-signal-status.ts}";
      StandardInput = "socket";
      StandardOutput = "socket";
      StandardError = "null";
      RuntimeMaxSec = "25s";
      MemoryMax = "128M";
      LimitCORE = 0;
      NoNewPrivileges = true;
      CapabilityBoundingSet = "";
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = "tmpfs";
      LoadCredentialEncrypted = [
        "bridge.netrc:${credentials}/bridge.netrc.cred"
        "bridge.pem:${credentials}/bridge.pem.cred"
      ];
      RestrictAddressFamilies = [
        "AF_UNIX"
        "AF_INET"
        "AF_INET6"
      ];
      IPAddressDeny = "any";
      IPAddressAllow = "127.0.0.1/32";
    };
  };
}
