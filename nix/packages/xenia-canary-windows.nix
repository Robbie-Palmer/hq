{
  fetchurl,
  lib,
  p7zip,
  stdenvNoCC,
}:

stdenvNoCC.mkDerivation {
  pname = "xenia-canary-windows";
  version = "8db8b2e";

  src = fetchurl {
    url = "https://github.com/xenia-canary/xenia-canary/releases/download/8db8b2e/xenia_canary_windows.7z";
    hash = "sha256-tlpnSm3NZ47QhfJ4COCvF7hsIwyeaCafTAPWId7Jo94=";
  };

  nativeBuildInputs = [ p7zip ];

  unpackPhase = ''
    runHook preUnpack
    7z x "$src"
    runHook postUnpack
  '';

  installPhase = ''
    runHook preInstall
    install -Dm0644 xenia_canary.exe "$out/bin/xenia_canary.exe"
    install -Dm0644 LICENSE "$out/share/licenses/xenia-canary-windows/LICENSE"
    runHook postInstall
  '';

  meta = {
    description = "Experimental Xbox 360 emulator, Windows Canary build";
    homepage = "https://github.com/xenia-canary/xenia-canary";
    license = lib.licenses.bsd3;
    platforms = lib.platforms.linux;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
