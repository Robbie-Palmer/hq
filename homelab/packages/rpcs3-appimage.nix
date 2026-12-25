{
  alsa-lib,
  coreutils,
  dwarfs,
  e2fsprogs,
  fetchurl,
  fontconfig,
  freetype,
  gmp,
  lib,
  libdrm,
  libglvnd,
  libgpg-error,
  libx11,
  libxcb,
  makeWrapper,
  stdenv,
  vulkan-loader,
  wayland,
  xkeyboard_config,
  zlib,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "rpcs3";
  version = "0.0.44-20769";

  src = fetchurl {
    url = "https://github.com/RPCS3/rpcs3-binaries-linux/releases/download/build-33afa21ffc9df88724b54fe610661dff569353ef/rpcs3-v${finalAttrs.version}-33afa21f_linux64.AppImage";
    hash = "sha256-zJCauyIhJWeRDxaYFrbPvu55+MkC2jLuBCOfWK+A41I=";
  };

  nativeBuildInputs = [
    dwarfs
    makeWrapper
  ];

  dontUnpack = true;

  installPhase = ''
    runHook preInstall

    app_dir="$out/libexec/rpcs3-appdir"
    mkdir -p "$app_dir" "$out/bin"
    dwarfsextract --input "$src" --output "$app_dir" --log-level warn
    chmod +x \
      "$app_dir/AppRun" \
      "$app_dir/checkrt/checkrt" \
      "$app_dir/usr/bin/rpcs3"
    patchShebangs "$app_dir/AppRun" "$app_dir/apprun-hooks"

    makeWrapper "$app_dir/AppRun" "$out/bin/rpcs3" \
      --set APPDIR "$app_dir" \
      --set XKB_CONFIG_ROOT "${xkeyboard_config}/share/X11/xkb" \
      --prefix PATH : ${lib.makeBinPath [ coreutils ]} \
      --prefix LD_LIBRARY_PATH : "$app_dir/usr/lib:${
        lib.makeLibraryPath [
          alsa-lib
          e2fsprogs
          fontconfig
          freetype
          gmp
          libdrm
          libglvnd
          libgpg-error
          libx11
          libxcb
          stdenv.cc.cc.lib
          vulkan-loader
          wayland
          zlib
        ]
      }"

    install -Dm0644 "$app_dir/rpcs3.desktop" "$out/share/applications/rpcs3.desktop"

    runHook postInstall
  '';

  meta = {
    description = "PlayStation 3 emulator and debugger";
    homepage = "https://rpcs3.net/";
    license = lib.licenses.gpl2Only;
    mainProgram = "rpcs3";
    platforms = [ "x86_64-linux" ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
})
