{
  description = "Autonomic satellite swarm C++ package and checks";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";

  outputs =
    { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
      pkgsFor = system: import nixpkgs { inherit system; };
      sourceRevision = self.rev or self.dirtyRev or "unknown";
      packageFor =
        system:
        let
          pkgs = pkgsFor system;
          catch2Source = pkgs.fetchFromGitHub {
            owner = "catchorg";
            repo = "Catch2";
            rev = "v3.16.0";
            hash = "sha256-vvPZTQzLNGIcdDbuo0w6sQvxzLdKFCl2LNwcHu0d5I8=";
          };
        in
        pkgs.stdenv.mkDerivation {
          pname = "autonomic-satellite-swarm";
          version = "2.0.0";
          src = self;

          nativeBuildInputs = [
            pkgs.cmake
            pkgs.ninja
          ];

          cmakeFlags = [
            "-DFETCHCONTENT_SOURCE_DIR_CATCH2=${catch2Source}"
            "-DSATELLITE_SWARM_SOURCE_REVISION=${sourceRevision}"
          ];

          doCheck = true;
          checkPhase = ''
            runHook preCheck
            ctest --output-on-failure --parallel "$NIX_BUILD_CORES"
            runHook postCheck
          '';

          installPhase = ''
            runHook preInstall
            install -Dm755 autonomic-satellite-swarm-simulation \
              "$out/bin/autonomic-satellite-swarm-simulation"
            install -Dm755 autonomic-satellite-swarm-resource-profile \
              "$out/bin/autonomic-satellite-swarm-resource-profile"
            install -Dm644 libsatellite_swarm.a "$out/lib/libsatellite_swarm.a"
            install -Dm644 libsatellite_swarm_simulation.a \
              "$out/lib/libsatellite_swarm_simulation.a"
            install -Dm644 libsgp4_reference.a "$out/lib/libsgp4_reference.a"
            mkdir -p "$out/include/satellite_swarm"
            cp -R "$src/src/satellite_swarm/." "$out/include/satellite_swarm"
            cp -R "$src/simulation/include/satellite_swarm/." \
              "$out/include/satellite_swarm"
            runHook postInstall
          '';

          meta = {
            description = "Fail-safe coordination prototype for autonomous satellite swarms";
            license = pkgs.lib.licenses.agpl3Plus;
            mainProgram = "autonomic-satellite-swarm-simulation";
            platforms = pkgs.lib.platforms.unix;
          };
        };
    in
    {
      lib.flakeContract = {
        version = 1;
        inherit supportedSystems;
        lockOwner = "cpp/autonomic-satellite-swarm";
      };

      packages = forAllSystems (system: {
        default = packageFor system;
        autonomic-satellite-swarm = packageFor system;
      });

      checks = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          flake-contract =
            assert self.lib.flakeContract.version == 1;
            assert builtins.elem system self.lib.flakeContract.supportedSystems;
            assert builtins.hasAttr system self.devShells;
            assert self.devShells.${system} ? default;
            assert builtins.hasAttr system self.formatter;
            pkgs.runCommand "satellite-swarm-flake-contract-v1" { } ''
              touch "$out"
            '';
          package = self.packages.${system}.default;
          package-linkage =
            pkgs.runCommand "satellite-swarm-package-linkage"
              {
                nativeBuildInputs = [ pkgs.stdenv.cc ];
              }
              "bash ${./scripts/check-installed-package.sh} ${
                self.packages.${system}.default
              } ${./tests/installed-package-smoke.cpp} $out";
        }
      );

      apps = forAllSystems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/autonomic-satellite-swarm-simulation";
          meta.description = "Run the deterministic satellite swarm simulation";
        };
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              pkgs.arduino-cli
              pkgs.clang
              pkgs.clang-tools
              pkgs.cmake
              pkgs.ninja
              pkgs.nixfmt-rfc-style
              pkgs.nodejs_24
            ];
          };
        }
      );

      formatter = forAllSystems (system: (pkgsFor system).nixfmt-rfc-style);
    };
}
