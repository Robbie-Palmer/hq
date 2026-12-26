{
  config,
  lib,
  pkgs,
  ...
}:

{
  imports = [
    ./dvd-import
    ./hardware-configuration.nix
  ];

  networking.hostName = "asus-desktop";

  nixpkgs.config.allowUnfree = true;

  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;
  boot.kernelPackages = pkgs.linuxPackages_6_12;

  services.xserver.videoDrivers = [ "nvidia" ];

  hardware.nvidia = {
    modesetting.enable = true;
    package = config.boot.kernelPackages.nvidiaPackages.stable;
    open = false;
    nvidiaSettings = false;
    nvidiaPersistenced = true;
  };

  hardware.nvidia-container-toolkit.enable = true;

  virtualisation.docker = {
    enable = true;
    package = pkgs.docker_29;
  };

  services.openssh.enable = true;
  services.tailscale = {
    enable = true;
    extraSetFlags = [ "--ssh" ];
  };

  networking.networkmanager.enable = true;
  networking.firewall.trustedInterfaces = [ "tailscale0" ];

  systemd.network.links."30-wake-on-lan" = {
    matchConfig.Type = "ether";
    linkConfig.WakeOnLan = "magic";
  };

  security.sudo.wheelNeedsPassword = false;

  time.timeZone = "Europe/London";

  users.users.robbie = {
    isNormalUser = true;
    extraGroups = [ "wheel" "docker" ];
    openssh.authorizedKeys.keys = [
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM10tppAS+3nlXzecNqk+YUuzwN2KtT5//gwoUqhDt36 robbiepalmer@live.co.uk"
    ];
  };

  environment.systemPackages = with pkgs; [
    git
    python3
  ];

  system.stateVersion = "25.11";
}
