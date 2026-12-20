{ pkgs, ... }:

let
  makemkvCurrent = pkgs.makemkv.overrideAttrs (
    _finalAttrs: _previousAttrs: {
      version = "2.1.0";
      srcs = [
        (pkgs.fetchurl {
          urls = [
            "https://www.makemkv.com/download/makemkv-bin-2.1.0.tar.gz"
            "https://www.makemkv.com/download/old/makemkv-bin-2.1.0.tar.gz"
          ];
          hash = "sha256-T4udI7ymchGT+vZb6IrPoCUTp6aDy03q+HzxcXDFG3k=";
        })
        (pkgs.fetchurl {
          urls = [
            "https://www.makemkv.com/download/makemkv-oss-2.1.0.tar.gz"
            "https://www.makemkv.com/download/old/makemkv-oss-2.1.0.tar.gz"
          ];
          hash = "sha256-NSEj5HAwskRYF5APRVOUCTXpc0kIMeW64Q3HJJA/MWE=";
        })
      ];
    }
  );

  dvdProtectionStatus = pkgs.writeShellApplication {
    name = "dvd-protection-status";
    runtimeInputs = with pkgs; [
      coreutils
      sg3_utils
    ];
    text = builtins.readFile ./scripts/dvd-protection-status;
  };

  dvdSourceStageTvMakemkv = pkgs.writeShellApplication {
    name = "dvd-source-stage-tv-makemkv";
    runtimeInputs = with pkgs; [
      coreutils
      ffmpeg
      findutils
      gawk
      makemkvCurrent
      dvdProtectionStatus
    ];
    text = builtins.readFile ./scripts/dvd-source-stage-tv-makemkv;
  };

  dvdSourceStageTv = pkgs.writeShellApplication {
    name = "dvd-source-stage-tv";
    runtimeInputs = [ dvdSourceStageTvMakemkv ];
    text = builtins.readFile ./scripts/dvd-source-stage-tv;
  };

  dvdSourceStageMakemkv = pkgs.writeShellApplication {
    name = "dvd-source-stage-makemkv";
    runtimeInputs = with pkgs; [
      coreutils
      ffmpeg
      findutils
      gawk
      makemkvCurrent
      dvdProtectionStatus
    ];
    text = builtins.readFile ./scripts/dvd-source-stage-makemkv;
  };

  dvdSourceStage = pkgs.writeShellApplication {
    name = "dvd-source-stage";
    runtimeInputs = [ dvdSourceStageMakemkv ];
    text = builtins.readFile ./scripts/dvd-source-stage;
  };

  dvdImport = pkgs.writeShellApplication {
    name = "dvd-import";
    runtimeInputs = with pkgs; [
      coreutils
      eject
      ffmpeg
      gawk
      handbrake
      openssh
      rsync
      util-linux
      dvdSourceStage
    ];
    text = builtins.readFile ./scripts/dvd-import;
  };

  dvdImportTv = pkgs.writeShellApplication {
    name = "dvd-import-tv";
    runtimeInputs = with pkgs; [
      coreutils
      eject
      ffmpeg
      gawk
      handbrake
      openssh
      rsync
      util-linux
      dvdSourceStageTv
    ];
    text = builtins.readFile ./scripts/dvd-import-tv;
  };
in
{
  # MakeMKV enumerates optical drives through the SCSI generic interface.
  boot.kernelModules = [ "sg" ];

  users.groups.cdrom = { };
  users.users.robbie.extraGroups = [ "cdrom" ];

  services.udev.extraRules = ''
    SUBSYSTEM=="block", KERNEL=="sr[0-9]*", GROUP="cdrom", MODE="0660"
    SUBSYSTEM=="scsi_generic", KERNEL=="sg[0-9]*", GROUP="cdrom", MODE="0660"
  '';

  environment.systemPackages = [
    dvdImport
    dvdImportTv
    dvdProtectionStatus
    dvdSourceStage
    dvdSourceStageTv
    pkgs.ffmpeg
    pkgs.handbrake
  ];

  systemd.tmpfiles.rules = [
    "d /data/dvd-imports 0755 robbie users - -"
    "d /data/dvd-imports/work 0755 robbie users - -"
    "d /data/dvd-imports/completed 0755 robbie users - -"
    "d /data/dvd-imports/tv-work 0755 robbie users - -"
    "d /data/dvd-imports/tv-completed 0755 robbie users - -"
  ];
}
