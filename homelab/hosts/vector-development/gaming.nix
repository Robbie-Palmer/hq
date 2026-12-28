{ config, pkgs, ... }:

let
  rpcs3Package = pkgs.callPackage ../../packages/rpcs3-appimage.nix { };
  cemuPackage = pkgs.cemu.overrideAttrs (old: {
    patches = (old.patches or [ ]) ++ [
      # Cemu PR 1519 is a three-commit series. Fetch each commit separately so
      # patch normalization preserves their application order.
      (pkgs.fetchpatch {
        url = "https://github.com/cemu-project/Cemu/commit/71c9faaba83a25510300dd528ab3fb1db3e0fb01.patch";
        hash = "sha256-3XGIBR6hJllf0YBxI9LMuyme8JjHu+8J73UqObYGDfQ=";
        excludes = [
          "src/resource/icons8_hotkeys.ico"
          "src/resource/icons8_hotkeys.png"
        ];
      })
      (pkgs.fetchpatch {
        url = "https://github.com/cemu-project/Cemu/commit/31ab6b8164755f0759b933647e3d43a166a9ed0b.patch";
        hash = "sha256-FkDqTuGNexkXc4PwnIMYlW/p0/quKbnuYJpPpev431Y=";
      })
      (pkgs.fetchpatch {
        url = "https://github.com/cemu-project/Cemu/commit/d61727782fa472b9c664a23a0c9ab42a63c9d0ec.patch";
        hash = "sha256-BSC6gSDHjYRIwogzNgAqZ3r8JtVHI2cBtuhPX0HzA5w=";
      })
      ./patches/cemu-toggle-fast-forward-2x.patch
    ];
  });
  xeniaCanary = pkgs.callPackage ../../packages/xenia-canary.nix { };
  xeniaCanaryWindows = pkgs.callPackage ../../packages/xenia-canary-windows.nix { };
  xeniaProfileXuid = "E0300000C06C287C";
  ps1BiosSha256 = "ab05d7bed4980fe1ddde6828b10b4968ab63d3f75dee3ef1deda16391ec29fb5";
  xeniaCanaryProton = pkgs.writeShellApplication {
    name = "xenia-canary-proton";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.umu-launcher
      pkgs.systemd
      pkgs.util-linux
      xeniaCanaryWindows
    ];
    runtimeEnv = {
      GAMEID = "0";
      PROTONFIXES_DISABLE = "1";
      PROTONPATH = "${pkgs.proton-ge-bin.steamcompattool}";
      WINEPREFIX = "/home/gaming/.local/share/xenia-canary-proton";
      XENIA_PROFILE_XUID = xeniaProfileXuid;
    };
    text = builtins.readFile ./scripts/launch-xenia-canary-proton.bash;
  };
  retroarchPackage = pkgs.retroarch.withCores (
    cores: with cores; [
      beetle-psx
      flycast
      melondsds
      mupen64plus
      play
    ]
  );

  gamingDisplay = pkgs.writeShellApplication {
    name = "vector-development-gaming-display";
    runtimeInputs = with pkgs; [
      coreutils
      glib
      gnused
      wireplumber
    ];
    text = builtins.readFile ./scripts/configure-gaming-display.bash;
  };

  steamRomManagerFormat = pkgs.formats.json { };
  steamDirectory = "/home/gaming/.local/share/Steam";
  romDirectory = "/home/gaming/ROMs";
  artworkTypes = {
    long = "";
    tall = "";
    hero = "";
    logo = "";
    icon = "";
  };
  steamArtwork = name: url: hash: {
    inherit name;
    path = pkgs.fetchurl { inherit url hash; };
  };
  steamArtworkRemoval = name: {
    inherit name;
    path = pkgs.writeText "remove-${name}" "";
  };
  rugratsSteamArtwork = pkgs.linkFarm "vector-rugrats-steam-artwork" [
    (steamArtwork "paris.png" "https://cdn2.steamgriddb.com/grid/aee33c7771743e3bf6c362dc85ecee17.png"
      "sha256-Qxf2JU7wwD5xvsvdR0jCrQKVYMLcB54YWT0OxFUonAA="
    )
    (steamArtwork "parisp.png" "https://cdn2.steamgriddb.com/grid/8042d588f29a8923d83eccc211dd0d94.png"
      "sha256-bfXsBbllojds4U//nAgOuXGLeZKF7WLO0YRdgIenKZA="
    )
    (steamArtwork "paris_hero.png"
      "https://cdn2.steamgriddb.com/hero/59e76cd95ffc3db50f66fe1d6bf9cb65.png"
      "sha256-iQrQjmvWbTIvu9MD1TE+elEZbnIZMroe6Fqy52fvJfY="
    )
    (steamArtwork "paris_logo.png"
      "https://cdn2.steamgriddb.com/logo/6590530011cde4a4fa4022eeb3e73fe9.png"
      "sha256-oCMLBJHuiyQ867++4uRwpBvBAUJi0orf1chJzTCh9tM="
    )
    (steamArtwork "paris_icon.ico"
      "https://cdn2.steamgriddb.com/icon/584e4e4455c1d3965aac714cb222409d.ico"
      "sha256-aU2ka8kIGRcUvwwtEuQzxGJHq7TaaFrrj5nnUC03v3g="
    )
    (steamArtwork "angelica.png"
      "https://cdn2.steamgriddb.com/grid/1b4c1afae2a4477623cf0c6b148a5dbe.png"
      "sha256-MzyZ8XqhsTNRmBiI6OqNsC+5sdGgF6rff3yTRIgZ6xI="
    )
    (steamArtwork "angelicap.png"
      "https://cdn2.steamgriddb.com/grid/f948a0d891d3928d5a31f319a01a614f.png"
      "sha256-P6LTYnhAm4fx47+sRt2C9nsZjaOk7u5GBiFnYMEejxM="
    )
    (steamArtwork "angelica_hero.png"
      "https://cdn2.steamgriddb.com/hero/da3670f634f3db272debb5010fa8b89a.png"
      "sha256-bnIgVkinpao/FCWE1fMO+PTmniwC/gzzIguM0MnhO4g="
    )
    (steamArtwork "angelica_logo.png"
      "https://cdn2.steamgriddb.com/logo/21353d3d417eb49d01e341ef047696ae.png"
      "sha256-0muKTIIFQ/LqIEZFVOL0yyfgYe0pI8oUZvj5EhW/wDA="
    )
    (steamArtwork "reptar.png" "https://cdn2.steamgriddb.com/grid/eaac60e60449590a4c1d5c185aedf1b5.png"
      "sha256-YUN0NT/9Y7Xfq9yORdeM7PpMAhcawJ+rf/fhqFamPJ8="
    )
    (steamArtwork "reptarp.jpg" "https://cdn2.steamgriddb.com/grid/79709d10581bb926717ae722258bc531.jpg"
      "sha256-Bd45bUmpPRPs+2b/onv5YvhUemugWKp8XQu2wPYLNr4="
    )
    (steamArtworkRemoval "reptar_hero.remove")
    (steamArtworkRemoval "reptar_logo.remove")
  ];
  controllers = {
    ps4 = null;
    ps5 = null;
    xbox360 = null;
    xboxone = null;
    switch_joycon_left = null;
    switch_joycon_right = null;
    switch_pro = null;
    neptune = null;
  };
  mkSteamRomParser =
    {
      id,
      title,
      category,
      emulator,
      arguments,
      directory,
      glob,
      displayTitle ? null,
      imageQuery ? null,
    }:
    {
      version = 25;
      parserType = "Glob";
      configTitle = title;
      parserId = id;
      steamCategories = [ category ];
      executable = {
        path = emulator;
        shortcutPassthrough = false;
        appendArgsToExecutable = true;
      };
      executableModifier = "\"\${exePath}\"";
      executableArgs = arguments;
      romDirectory = directory;
      inherit steamDirectory;
      startInDirectory = "";
      userAccounts.specifiedAccounts = [ "Global" ];
      parserInputs.glob = glob;
      titleFromVariable = {
        limitToGroups = [ ];
        skipFileIfVariableWasNotFound = false;
        caseInsensitiveVariables = false;
      };
      fuzzyMatch = {
        removeCharacters = true;
        removeBrackets = true;
        replaceDiacritics = true;
      };
      inherit controllers;
      steamInputEnabled = "0";
      onlineImageQueries = [
        (if imageQuery == null then "\${fuzzyTitle}" else imageQuery)
      ];
      imageProviders = [ "sgdb" ];
      imageProviderAPIs = {
        sgdb = {
          nsfw = false;
          humor = false;
          imageMotionTypes = [ "static" ];
          styles = [ ];
          stylesHero = [ ];
          stylesLogo = [ ];
          stylesIcon = [ ];
        };
        steamCDN = { };
      };
      imagePool = if imageQuery == null then "\${fuzzyTitle}" else imageQuery;
      defaultImage = artworkTypes;
      localImages = artworkTypes;
      titleModifier = if displayTitle == null then "\${fuzzyTitle}" else displayTitle;
      drmProtect = false;
      disabled = false;
    };
  steamRomManagerConfigurations = steamRomManagerFormat.generate "userConfigurations.json" [
    (mkSteamRomParser {
      id = "vector-nintendo-64";
      title = "Nintendo 64 - RetroArch - Mupen64Plus Next";
      category = "Nintendo 64";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/mupen64plus_next_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/n64";
      glob = "\${title}@(.n64|.N64|.v64|.V64|.z64|.Z64)";
    })
    (mkSteamRomParser {
      id = "vector-donkey-kong-64-original";
      title = "Donkey Kong 64 Original - RetroArch - Mupen64Plus Next";
      category = "Nintendo 64";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/mupen64plus_next_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/n64-originals/donkey-kong-64";
      glob = "\${title}@(.n64|.N64|.v64|.V64|.z64|.Z64)";
      displayTitle = "ORIGINAL - Donkey Kong 64";
      imageQuery = "Donkey Kong 64";
    })
    (mkSteamRomParser {
      # Keep the old shared parser ID for one labelled entry. Its removal pass
      # clears shortcuts created before the two mods had separate parsers.
      id = "vector-nintendo-64-mods";
      title = "Donkey Kong 64 Tag Anywhere - RetroArch - Mupen64Plus Next";
      category = "Nintendo 64 Mods";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/mupen64plus_next_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/n64-mods/tag-anywhere";
      glob = "\${title}@(.n64|.N64|.v64|.V64|.z64|.Z64)";
      displayTitle = "TAG ANYWHERE - Donkey Kong 64";
      imageQuery = "Donkey Kong 64";
    })
    (mkSteamRomParser {
      id = "vector-donkey-kong-64-randomizer";
      title = "Donkey Kong 64 Randomizer - RetroArch - Mupen64Plus Next";
      category = "Nintendo 64 Mods";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/mupen64plus_next_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/n64-mods/randomizer";
      glob = "\${title}@(.n64|.N64|.v64|.V64|.z64|.Z64)";
      displayTitle = "RANDOMIZER - Donkey Kong 64";
      imageQuery = "Donkey Kong 64";
    })
    (mkSteamRomParser {
      id = "vector-nintendo-ds";
      title = "Nintendo DS - RetroArch - melonDS DS";
      category = "Nintendo DS";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/melondsds_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/nds";
      glob = "\${title}@(.nds|.NDS)";
    })
    (mkSteamRomParser {
      id = "vector-nintendo-3ds";
      title = "Nintendo 3DS - Azahar";
      category = "Nintendo 3DS";
      emulator = "${pkgs.azahar}/bin/azahar";
      arguments = "-f \"\${filePath}\"";
      directory = "${romDirectory}/3ds";
      glob = "\${title}@(.3ds|.3DS|.3dsx|.3DSX|.cci|.CCI|.cxi|.CXI)";
    })
    (mkSteamRomParser {
      id = "vector-playstation";
      title = "PlayStation - RetroArch - Beetle PSX";
      category = "PlayStation";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig \"${retroArchCouchHotkeys}|${retroArchPs1Controller}\" -f -L ${retroarchPackage}/lib/retroarch/cores/mednafen_psx_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/psx";
      glob = "**/\${title}@(.ccd|.CCD|.chd|.CHD|.cue|.CUE|.m3u|.M3U|.pbp|.PBP|.toc|.TOC)";
    })
    (mkSteamRomParser {
      id = "vector-playstation-2";
      title = "PlayStation 2 - RetroArch - Play! HLE";
      category = "PlayStation 2";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/play_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/ps2";
      glob = "\${title}@(.chd|.CHD|.cso|.CSO|.cue|.CUE|.elf|.ELF|.iso|.ISO|.isz|.ISZ)";
    })
    (mkSteamRomParser {
      id = "vector-gamecube";
      title = "Nintendo GameCube - Dolphin";
      category = "GameCube";
      emulator = "${pkgs.dolphin-emu}/bin/dolphin-emu";
      arguments = "-b -C Dolphin.Core.CPUThread=True -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.ConfirmStop=False -e \"\${filePath}\"";
      directory = "${romDirectory}/gamecube";
      glob = "\${title}@(.ciso|.CISO|.gcm|.GCM|.gcz|.GCZ|.iso|.ISO|.nkit.iso|.NKIT.ISO|.rvz|.RVZ|.wia|.WIA)";
    })
    (mkSteamRomParser {
      id = "vector-metal-gear-solid-twin-snakes-disc-1";
      title = "Metal Gear Solid The Twin Snakes Disc 1 - Dolphin";
      category = "GameCube";
      emulator = "${pkgs.dolphin-emu}/bin/dolphin-emu";
      arguments = "-b -C Dolphin.Core.CPUThread=True -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.ConfirmStop=False -e \"\${filePath}\"";
      directory = "${romDirectory}/gamecube-multi-disc/metal-gear-solid-the-twin-snakes/disc-1";
      glob = "\${title}@(.ciso|.CISO|.gcm|.GCM|.gcz|.GCZ|.iso|.ISO|.nkit.iso|.NKIT.ISO|.rvz|.RVZ|.wia|.WIA)";
      displayTitle = "DISC 1 - Metal Gear Solid: The Twin Snakes";
      imageQuery = "Metal Gear Solid: The Twin Snakes";
    })
    (mkSteamRomParser {
      id = "vector-metal-gear-solid-twin-snakes-disc-2";
      title = "Metal Gear Solid The Twin Snakes Disc 2 - Dolphin";
      category = "GameCube";
      emulator = "${pkgs.dolphin-emu}/bin/dolphin-emu";
      arguments = "-b -C Dolphin.Core.CPUThread=True -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.ConfirmStop=False -e \"\${filePath}\"";
      directory = "${romDirectory}/gamecube-multi-disc/metal-gear-solid-the-twin-snakes/disc-2";
      glob = "\${title}@(.ciso|.CISO|.gcm|.GCM|.gcz|.GCZ|.iso|.ISO|.nkit.iso|.NKIT.ISO|.rvz|.RVZ|.wia|.WIA)";
      displayTitle = "DISC 2 - Metal Gear Solid: The Twin Snakes";
      imageQuery = "Metal Gear Solid: The Twin Snakes";
    })
    (mkSteamRomParser {
      id = "vector-wii";
      title = "Nintendo Wii - Dolphin";
      category = "Wii";
      emulator = "${pkgs.dolphin-emu}/bin/dolphin-emu";
      arguments = "-b -C Dolphin.Core.CPUThread=True -C Dolphin.Display.Fullscreen=True -C Dolphin.Interface.ConfirmStop=False -e \"\${filePath}\"";
      directory = "${romDirectory}/wii";
      glob = "\${title}@(.ciso|.CISO|.gcz|.GCZ|.iso|.ISO|.rvz|.RVZ|.wad|.WAD|.wbfs|.WBFS|.wia|.WIA)";
    })
    (mkSteamRomParser {
      id = "vector-dreamcast";
      title = "Sega Dreamcast - RetroArch - Flycast";
      category = "Dreamcast";
      emulator = "${retroarchPackage}/bin/retroarch";
      arguments = "--appendconfig ${retroArchCouchHotkeys} -f -L ${retroarchPackage}/lib/retroarch/cores/flycast_libretro.so \"\${filePath}\"";
      directory = "${romDirectory}/dreamcast";
      glob = "\${title}@(.cdi|.CDI|.chd|.CHD|.cue|.CUE|.gdi|.GDI)";
    })
    (mkSteamRomParser {
      id = "vector-playstation-portable";
      title = "PlayStation Portable - PPSSPP";
      category = "PlayStation Portable";
      emulator = "${pkgs.ppsspp}/bin/ppsspp";
      arguments = "--fullscreen --pause-menu-exit \"\${filePath}\"";
      directory = "${romDirectory}/psp";
      glob = "\${title}@(.cso|.CSO|.iso|.ISO|.pbp|.PBP)";
    })
    (mkSteamRomParser {
      id = "vector-wii-u";
      title = "Nintendo Wii U - Cemu";
      category = "Wii U";
      emulator = "${cemuPackage}/bin/cemu";
      arguments = "--fullscreen --game \"\${filePath}\"";
      directory = "${romDirectory}/wiiu";
      glob = "\${title}@(.rpx|.RPX|.wua|.WUA|.wud|.WUD|.wux|.WUX)";
    })
    (mkSteamRomParser {
      id = "vector-xbox-360";
      title = "Xbox 360 - Xenia Canary via Proton";
      category = "Xbox 360";
      emulator = "${xeniaCanaryProton}/bin/xenia-canary-proton";
      arguments = "\"\${filePath}\" --fullscreen=true --gpu=d3d12 --apu=sdl --hid=sdl --readback_resolve=full --occlusion_query=fast --depth_bias_shader_offset=true --storage_root=Z:/home/gaming/.local/share/xenia-canary-windows --content_root=Z:/home/gaming/.local/share/xenia-canary/content --cache_root=Z:/home/gaming/.cache/xenia-canary-windows --discord=false";
      directory = "${romDirectory}/xbox360";
      glob = "\${title}@(.iso|.ISO)";
    })
    (mkSteamRomParser {
      id = "vector-playstation-3-disc";
      title = "PlayStation 3 Disc - RPCS3";
      category = "PlayStation 3";
      emulator = "${rpcs3Package}/bin/rpcs3";
      arguments = "--no-gui --fullscreen \"\${filePath}\"";
      directory = "${romDirectory}/ps3";
      glob = "\${title}@(.iso|.ISO)";
    })
    (mkSteamRomParser {
      id = "vector-playstation-3-extracted";
      title = "PlayStation 3 Extracted - RPCS3";
      category = "PlayStation 3";
      emulator = "${rpcs3Package}/bin/rpcs3";
      arguments = "--no-gui --fullscreen \"\${filePath}\"";
      directory = "${romDirectory}/ps3";
      glob = "\${title}/PS3_GAME/USRDIR/EBOOT.BIN";
    })
  ];
  steamRomManagerSettings = steamRomManagerFormat.generate "userSettings.json" {
    version = 10;
    fuzzyMatcher = {
      timestamps = {
        check = 0;
        download = 0;
      };
      verbose = false;
      filterProviders = true;
    };
    environmentVariables = {
      inherit steamDirectory;
      userAccounts = [ "70619935" ];
      romsDirectory = romDirectory;
      retroarchPath = "${retroarchPackage}/bin/retroarch";
      raCoresDirectory = "${retroarchPackage}/lib/retroarch/cores";
      localImagesDirectory = "";
    };
    previewSettings = {
      retrieveCurrentSteamImages = true;
      disableCategories = false;
      deleteDisabledShortcuts = false;
      imageZoomPercentage = 30;
      imageLoadStrategy = "loadLazy";
      hideUserAccount = true;
    };
    enabledProviders = [ "sgdb" ];
    batchDownloadSize = 50;
    dnsServers = [ ];
    language = "en-US";
    theme = "Deck";
    emudeckInstall = false;
    autoUpdate = false;
    offlineMode = false;
    navigationWidth = 0;
    clearLogOnTest = false;
    autoKillSteam = false;
    autoRestartSteam = false;
  };
  melonDsOptions = pkgs.writeText "melonDS DS.opt" ''
    melonds_number_of_screen_layouts = "3"
    melonds_screen_layout1 = "left-right"
    melonds_screen_layout2 = "hybrid-top"
    melonds_screen_layout3 = "hybrid-bottom"
    melonds_show_cursor = "timeout"
    melonds_touch_mode = "joystick"
  '';
  steamRomLibrary = pkgs.writeShellApplication {
    name = "vector-development-steam-rom-library";
    runtimeInputs = with pkgs; [
      coreutils
      dolphin-emu
      findutils
      jq
      perl
      procps
      steam-rom-manager
    ];
    text = builtins.readFile ./scripts/configure-steam-rom-library.bash;
  };
  emulatorSaveBackup = pkgs.writeShellApplication {
    name = "vector-development-emulator-save-backup";
    runtimeInputs = with pkgs; [
      coreutils
      findutils
      gnutar
      procps
      zstd
    ];
    text = builtins.readFile ./scripts/backup-emulator-saves.bash;
  };
  retroAchievementsConfig = pkgs.writeShellApplication {
    name = "vector-development-configure-retroachievements";
    runtimeInputs = with pkgs; [
      coreutils
      util-linux
    ];
    text = builtins.readFile ./scripts/configure-retroachievements.bash;
  };
  rpcnConfig = pkgs.writeShellApplication {
    name = "vector-development-configure-rpcn";
    runtimeInputs = with pkgs; [
      coreutils
      util-linux
    ];
    text = builtins.readFile ./scripts/configure-rpcn.bash;
  };
  rpcs3Config = pkgs.writeShellApplication {
    name = "vector-development-configure-rpcs3";
    runtimeInputs = with pkgs; [ gnused ];
    text = builtins.readFile ./scripts/configure-rpcs3.bash;
  };
  currentSteamGameExit = pkgs.writeShellApplication {
    name = "vector-development-exit-current-steam-game";
    runtimeInputs = with pkgs; [
      gawk
      procps
    ];
    text = builtins.readFile ./scripts/exit-current-steam-game.bash;
  };
  gamingControllerRemap = pkgs.writeShellApplication {
    name = "vector-development-remap-gaming-controller";
    runtimeInputs = with pkgs; [
      coreutils
      evsieve
      findutils
      util-linux
    ];
    text = builtins.readFile ./scripts/remap-gaming-controller.bash;
  };
  emulatorFastForwardConfig = pkgs.writeShellApplication {
    name = "vector-development-configure-emulator-fast-forward";
    runtimeInputs = with pkgs; [
      coreutils
      gnugrep
      python3
      util-linux
    ];
    text = builtins.readFile ./scripts/configure-emulator-fast-forward.bash;
  };
  ps1EmulationConfig = pkgs.writeShellApplication {
    name = "vector-development-configure-ps1-emulation";
    runtimeInputs = with pkgs; [
      coreutils
      findutils
    ];
    text = builtins.readFile ./scripts/configure-ps1-emulation.bash;
  };
  gamingControllerUdevRules = pkgs.writeTextFile {
    name = "vector-8bitdo-remap-udev-rules";
    destination = "/lib/udev/rules.d/74-vector-8bitdo-remap.rules";
    text = ''
      SUBSYSTEM=="hidraw", KERNEL=="hidraw*", ATTRS{idVendor}=="2dc8", ATTRS{serial}=="600957267B", MODE:="0600", GROUP:="root", TAG-="uaccess", RUN:="${pkgs.coreutils}/bin/true"
      SUBSYSTEM=="input", KERNEL=="event*", ATTRS{idVendor}=="2dc8", ATTRS{serial}=="600957267B", MODE:="0600", GROUP:="root", TAG-="uaccess", RUN:="${pkgs.coreutils}/bin/true"
      SUBSYSTEM=="input", KERNEL=="js*", ATTRS{idVendor}=="2dc8", ATTRS{serial}=="600957267B", MODE:="0600", GROUP:="root", TAG-="uaccess", RUN:="${pkgs.coreutils}/bin/true"
    '';
  };
  retroArchCouchHotkeys = pkgs.writeText "retroarch-couch-hotkeys.cfg" (
    builtins.readFile ./configs/retroarch-couch-hotkeys.cfg
  );
  retroArchPs1Controller = pkgs.writeText "retroarch-ps1-controller.cfg" (
    builtins.readFile ./configs/retroarch-ps1-controller.cfg
  );
  retroArchBeetlePs1Options = pkgs.writeText "Beetle PSX.opt" (
    builtins.readFile ./configs/retroarch-beetle-psx.opt
  );
  dolphinGameCubeControllerConfig = pkgs.writeText "dolphin-gcpad-8bitdo.ini" (
    builtins.readFile ./configs/dolphin-gcpad-8bitdo.ini
  );
  dolphinHotkeyConfig = pkgs.writeText "dolphin-hotkeys-8bitdo.ini" (
    builtins.readFile ./configs/dolphin-hotkeys-8bitdo.ini
  );
  rpcs3InputConfig = pkgs.writeText "rpcs3-input-8bitdo.yml" (
    builtins.readFile ./configs/rpcs3-input-8bitdo.yml
  );
  rpcs3GameControllerDb = pkgs.writeText "rpcs3-gamecontrollerdb.txt" (
    builtins.readFile ./configs/rpcs3-gamecontrollerdb.txt
  );
in
{
  hardware.graphics.enable32Bit = true;

  programs = {
    gamemode.enable = true;
    gamescope = {
      enable = true;
      capSysNice = false;
    };
    steam = {
      enable = true;
      extest.enable = false;
      protontricks.enable = true;
      extraCompatPackages = [ pkgs.proton-ge-bin ];
      extraPackages = with pkgs; [
        gamemode
        mangohud
      ];
    };
  };

  services.displayManager = {
    autoLogin = {
      enable = true;
      user = "gaming";
    };
    defaultSession = "gnome";
  };
  services.udisks2.enable = true;

  # Steam and the generic desktop rules grant controller access before logind
  # queues uaccess at 73. Revoke this physical controller at 74 and remove that
  # queued action so Steam can see only the remapped virtual couch controller.
  services.udev.packages = [ gamingControllerUdevRules ];

  boot.kernelModules = [ "uinput" ];

  security.sudo.extraRules = [
    {
      users = [ "gaming" ];
      commands = [
        {
          command = "${pkgs.systemd}/bin/systemctl restart gaming-controller-remap.service";
          options = [ "NOPASSWD" ];
        }
      ];
    }
  ];

  systemd.services.gaming-controller-remap = {
    description = "Remap the couch controller and provide shared emulator hotkeys";
    wantedBy = [ "multi-user.target" ];
    after = [ "systemd-udev-settle.service" ];
    serviceConfig = {
      Type = "simple";
      ExecStart = "${gamingControllerRemap}/bin/vector-development-remap-gaming-controller ${currentSteamGameExit}/bin/vector-development-exit-current-steam-game /run/user/1001/vector-xenia-fast-forward";
      Restart = "on-failure";
      RestartSec = 2;
    };
  };

  systemd.tmpfiles.rules = [
    "d /home/gaming/SaveBackups 0750 gaming gaming - -"
    "d /home/gaming/SaveBackups/automatic 0750 gaming gaming - -"
    "d /home/gaming/SaveBackups/ludusavi 0750 gaming gaming - -"
    "d /home/gaming/.config/rpcs3/input_configs 0755 gaming gaming - -"
    "d /home/gaming/.config/rpcs3/input_configs/global 0755 gaming gaming - -"
    "z /home/gaming/.config/rpcs3/rpcn.yml 0600 gaming gaming - -"
  ];

  systemd.user.services = {
    emulator-fast-forward-config = {
      description = "Configure L4 fast-forward across the couch emulators";
      wantedBy = [ "graphical-session.target" ];
      before = [ "steam-big-picture.service" ];
      partOf = [ "graphical-session.target" ];
      restartTriggers = [ emulatorFastForwardConfig ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${emulatorFastForwardConfig}/bin/vector-development-configure-emulator-fast-forward /home/gaming";
        RemainAfterExit = true;
      };
    };

    ps1-emulation-config = {
      description = "Configure accurate PS1 emulation and migrate memory cards";
      wantedBy = [ "graphical-session.target" ];
      before = [
        "steam-big-picture.service"
        "steam-rom-library.service"
      ];
      partOf = [ "graphical-session.target" ];
      restartTriggers = [
        ps1EmulationConfig
        retroArchBeetlePs1Options
      ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = [
          "${ps1EmulationConfig}/bin/vector-development-configure-ps1-emulation /home/gaming ${ps1BiosSha256}"
          "${pkgs.coreutils}/bin/install -D --mode=0600 ${retroArchBeetlePs1Options} '/home/gaming/.config/retroarch/config/Beetle PSX/Beetle PSX.opt'"
        ];
        RemainAfterExit = true;
      };
    };

    dolphin-controller-config = {
      description = "Configure Dolphin for the couch gaming controller";
      wantedBy = [ "graphical-session.target" ];
      before = [ "steam-big-picture.service" ];
      partOf = [ "graphical-session.target" ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = [
          "${pkgs.coreutils}/bin/install -D --mode=0600 ${dolphinGameCubeControllerConfig} /home/gaming/.config/dolphin-emu/GCPadNew.ini"
          "${pkgs.coreutils}/bin/install -D --mode=0600 ${dolphinHotkeyConfig} /home/gaming/.config/dolphin-emu/Hotkeys.ini"
        ];
        RemainAfterExit = true;
      };
    };

    rpcs3-controller-config = {
      description = "Configure RPCS3 for the couch gaming controller";
      wantedBy = [ "graphical-session.target" ];
      before = [ "steam-big-picture.service" ];
      partOf = [ "graphical-session.target" ];
      restartTriggers = [
        rpcs3Config
        rpcs3GameControllerDb
        rpcs3InputConfig
      ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = [
          "${pkgs.coreutils}/bin/install -D --mode=0600 ${rpcs3InputConfig} /home/gaming/.config/rpcs3/input_configs/global/Default.yml"
          "${pkgs.coreutils}/bin/install -D --mode=0600 ${rpcs3GameControllerDb} /home/gaming/.config/rpcs3/input_configs/gamecontrollerdb.txt"
          "${rpcs3Config}/bin/vector-development-configure-rpcs3 /home/gaming/.config/rpcs3/config.yml /home/gaming/.config/rpcs3/GuiConfigs/CurrentSettings.ini 'NVIDIA GeForce RTX 4080 Laptop GPU'"
        ];
        RemainAfterExit = true;
      };
    };

    vector-gaming-display = {
      description = "Use the Sony TV for the couch gaming session";
      wantedBy = [ "graphical-session.target" ];
      after = [ "graphical-session.target" ];
      partOf = [ "graphical-session.target" ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${gamingDisplay}/bin/vector-development-gaming-display";
        RemainAfterExit = true;
      };
    };

    steam-rom-library = {
      description = "Publish the couch emulator library to Steam";
      wantedBy = [ "graphical-session.target" ];
      after = [
        "graphical-session.target"
        "ps1-emulation-config.service"
        "vector-gaming-display.service"
      ];
      before = [ "steam-big-picture.service" ];
      partOf = [ "graphical-session.target" ];
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${steamRomLibrary}/bin/vector-development-steam-rom-library ${steamRomManagerConfigurations} ${steamRomManagerSettings} ${melonDsOptions} ${rugratsSteamArtwork} ${ps1BiosSha256}";
        RemainAfterExit = true;
      };
    };

    steam-big-picture = {
      description = "Start Steam Big Picture for the couch gaming account";
      wantedBy = [ "graphical-session.target" ];
      restartTriggers = [
        steamRomManagerConfigurations
        steamRomManagerSettings
        melonDsOptions
      ];
      wants = [
        "emulator-fast-forward-config.service"
        "ps1-emulation-config.service"
        "vector-gaming-display.service"
      ];
      after = [
        "emulator-fast-forward-config.service"
        "graphical-session.target"
        "ps1-emulation-config.service"
        "rpcs3-controller-config.service"
        "steam-rom-library.service"
        "vector-gaming-display.service"
      ];
      requires = [ "steam-rom-library.service" ];
      partOf = [ "graphical-session.target" ];
      unitConfig.ConditionUser = "gaming";
      environment = {
        __GLX_VENDOR_LIBRARY_NAME = "nvidia";
        __NV_PRIME_RENDER_OFFLOAD = "1";
        __VK_LAYER_NV_optimus = "NVIDIA_only";
      };
      serviceConfig = {
        ExecStart = "${config.programs.steam.package}/bin/steam -gamepadui";
        Restart = "on-failure";
        RestartSec = 5;
      };
    };

    emulator-save-backup = {
      description = "Back up couch emulator saves";
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${emulatorSaveBackup}/bin/vector-development-emulator-save-backup";
      };
    };

    ludusavi-save-backup = {
      description = "Back up Steam and Proton saves with Ludusavi";
      unitConfig.ConditionUser = "gaming";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${pkgs.ludusavi}/bin/ludusavi backup --path /home/gaming/SaveBackups/ludusavi --force --format zip --compression zstd --compression-level 3 --full-limit 5 --differential-limit 5 --no-cloud-sync";
        Nice = 10;
        IOSchedulingClass = "idle";
      };
    };
  };

  systemd.user.timers.emulator-save-backup = {
    description = "Back up couch emulator saves daily";
    wantedBy = [ "timers.target" ];
    unitConfig.ConditionUser = "gaming";
    timerConfig = {
      OnCalendar = "daily";
      Persistent = true;
      RandomizedDelaySec = "30m";
      Unit = "emulator-save-backup.service";
    };
  };

  systemd.user.timers.ludusavi-save-backup = {
    description = "Back up Steam and Proton saves daily";
    wantedBy = [ "timers.target" ];
    unitConfig.ConditionUser = "gaming";
    timerConfig = {
      OnCalendar = "*-*-* 05:00:00";
      Persistent = true;
      RandomizedDelaySec = "30m";
      Unit = "ludusavi-save-backup.service";
    };
  };

  users = {
    groups.gaming.gid = 1001;
    users.gaming = {
      isNormalUser = true;
      uid = 1001;
      group = "gaming";
      description = "Couch gaming";
      initialHashedPassword = "!";
      extraGroups = [
        "gamemode"
        "video"
      ];
    };
  };

  environment.systemPackages = with pkgs; [
    azahar
    cemuPackage
    dolphin-emu
    igir
    ludusavi
    mame-tools
    mangohud
    p7zip
    ppsspp
    rpcs3Package
    steam-rom-manager
    retroarchPackage
    retroAchievementsConfig
    rpcnConfig
    xeniaCanary
    xeniaCanaryProton
    xeniaCanaryWindows
  ];
}
