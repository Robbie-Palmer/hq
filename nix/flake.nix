{
  description = "Home lab machines declared as code";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    nixpkgs2605.url = "github:NixOS/nixpkgs/nixos-26.05";

    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    nixos-anywhere = {
      url = "github:nix-community/nixos-anywhere";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      disko,
      nixos-anywhere,
      nixpkgs,
      nixpkgs2605,
    }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
      pkgsFor = system: import nixpkgs { inherit system; };
      configurationRevision =
        let
          stagedRevisionPath = ./configuration-revision;
          stagedRevision =
            if builtins.pathExists stagedRevisionPath then
              nixpkgs.lib.strings.removeSuffix "\n" (builtins.readFile stagedRevisionPath)
            else
              null;
          cleanRevision = self.rev or null;
          dirtyRevision = self.dirtyRev or null;
        in
        if stagedRevision != null && stagedRevision != "" then
          stagedRevision
        else if cleanRevision != null then
          cleanRevision
        else if dirtyRevision != null then
          dirtyRevision
        else
          "source-${builtins.baseNameOf (toString self.outPath)}";
    in
    {
      lib.flakeContract = {
        version = 1;
        inherit supportedSystems;
        lockOwner = "homelab";
      };

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [ pkgs.nixfmt-rfc-style ];
          };
        }
      );

      checks = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          remoteLifecycle = self.nixosConfigurations.remote-development.config.homelab.hostLifecycle;
          vectorLifecycle = self.nixosConfigurations.vector-development.config.homelab.hostLifecycle;
          vectorNvidiaContainerToolkit =
            self.nixosConfigurations.vector-development.config.hardware.nvidia-container-toolkit;
          vectorCaches =
            self.nixosConfigurations.vector-development.config.homelab.hostLifecycle.binaryCaches;
          remoteCaches =
            self.nixosConfigurations.remote-development.config.homelab.hostLifecycle.binaryCaches;
          vectorPowerProfile =
            self.nixosConfigurations.vector-development.config.systemd.services.vector-development-power-profile;
        in
        {
          flake-contract =
            assert self.lib.flakeContract.version == 1;
            assert builtins.elem system self.lib.flakeContract.supportedSystems;
            assert builtins.hasAttr system self.devShells;
            assert self.devShells.${system} ? default;
            assert builtins.hasAttr system self.formatter;
            assert builtins.hasAttr "configuration-revision" self.nixosModules;
            assert builtins.hasAttr "host-lifecycle" self.nixosModules;
            assert self.nixosConfigurations ? asus-desktop;
            assert self.nixosConfigurations ? remote-development;
            assert self.nixosConfigurations ? vector-development;
            pkgs.runCommand "homelab-flake-contract-v1" { } ''
              test ${toString self.lib.flakeContract.version} = 1
              touch "$out"
            '';

          host-lifecycle-contract =
            assert self.nixosConfigurations.remote-development.config.system.configurationRevision != null;
            assert self.nixosConfigurations.vector-development.config.system.configurationRevision != null;
            assert remoteLifecycle.enable;
            assert remoteLifecycle.profile == "vm";
            assert remoteLifecycle.requiredMounts == [
              "/"
              "/srv/remote-development"
            ];
            assert vectorLifecycle.enable;
            assert vectorLifecycle.profile == "hardware";
            assert vectorLifecycle.requiredMounts == [ "/" ];
            assert builtins.length remoteLifecycle.k3s.nodeLabels == 3;
            assert builtins.length vectorLifecycle.k3s.nodeLabels == 4;
            assert vectorCaches == remoteCaches;
            assert builtins.length vectorCaches == 1;
            assert self.nixosConfigurations.vector-development.config.nix.settings.connect-timeout == 3;
            assert self.nixosConfigurations.vector-development.config.nix.settings.download-attempts == 1;
            assert self.nixosConfigurations.vector-development.config.nix.settings.fallback;
            assert vectorNvidiaContainerToolkit.device-name-strategy == "uuid";
            assert vectorPowerProfile.wantedBy == [ "graphical.target" ];
            assert builtins.elem "power-profiles-daemon.service" vectorPowerProfile.after;
            pkgs.runCommand "homelab-host-lifecycle-contract-v1" { } ''
              touch "$out"
            '';
        }
      );

      formatter = forAllSystems (system: (pkgsFor system).nixfmt-rfc-style);

      packages.x86_64-linux.nixos-anywhere = nixos-anywhere.packages.x86_64-linux.default;

      packages.x86_64-linux.finance-signoff-image =
        import ./packages/finance-signoff/image.nix nixpkgs2605.legacyPackages.x86_64-linux;

      packages.x86_64-linux.finance-signoff-node = nixpkgs2605.legacyPackages.x86_64-linux.nodejs_24;

      packages.x86_64-linux.host-lifecycle-vm-test =
        let
          pkgs = pkgsFor "x86_64-linux";
        in
        pkgs.testers.runNixOSTest {
          name = "host-lifecycle-vm";
          nodes.machine = {
            imports = [ self.nixosModules.host-lifecycle ];
            system.configurationRevision = "disposable-vm-test";
            homelab.hostLifecycle = {
              enable = true;
              profile = "vm";
              hostName = "lifecycle-test";
              stateVersion = "25.11";
              operator.authorizedKeys = [
                "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKxWk5kYSL6V6jYwB6XRmOLb3NmDdxwjcA6B3QyVAQ6M lifecycle-test"
              ];
              k3s.enable = false;
              requiredMounts = [ "/" ];
              secretBootstrapPaths = [ "/run/keys/lifecycle-test" ];
            };
          };
          testScript = ''
            machine.start()
            machine.wait_for_unit("multi-user.target")
            machine.succeed("test $(hostname) = lifecycle-test")
            machine.succeed("id robbie")
            machine.succeed("systemctl is-enabled sshd.service")
            machine.succeed("systemctl is-enabled tailscaled.service")
            machine.succeed("test $(nixos-version --configuration-revision) = disposable-vm-test")
            machine.succeed("nix show-config | grep '^experimental-features = ' | grep -F flakes | grep -F nix-command")
          '';
        };

      apps.x86_64-linux.nixos-anywhere = {
        type = "app";
        program = "${self.packages.x86_64-linux.nixos-anywhere}/bin/nixos-anywhere";
        meta.description = "Install a NixOS configuration on a remote host";
      };

      nixosModules.configuration-revision = {
        system.configurationRevision = configurationRevision;
      };

      nixosModules.host-lifecycle = import ./modules/host-lifecycle.nix;

      nixosConfigurations.asus-desktop = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          ./hosts/asus-desktop
          self.nixosModules.configuration-revision
        ];
      };

      nixosConfigurations.remote-development = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          disko.nixosModules.disko
          self.nixosModules.host-lifecycle
          ./hosts/remote-development
          self.nixosModules.configuration-revision
        ];
      };

      nixosConfigurations.vector-development = nixpkgs2605.lib.nixosSystem {
        system = "x86_64-linux";
        specialArgs.stablePkgs = nixpkgs.legacyPackages.x86_64-linux;
        modules = [
          disko.nixosModules.disko
          self.nixosModules.host-lifecycle
          ./hosts/vector-development
          self.nixosModules.configuration-revision
        ];
      };
    };
}
