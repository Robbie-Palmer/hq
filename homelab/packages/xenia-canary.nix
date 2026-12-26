{
  appimageTools,
  fetchurl,
  lib,
  makeWrapper,
}:

let
  pname = "xenia-canary";
  version = "8db8b2e";
  src = fetchurl {
    url = "https://github.com/xenia-canary/xenia-canary/releases/download/${version}/xenia_canary_linux.AppImage";
    hash = "sha256-ULjWUGNOhR3MRVLbbDgsZIfh8bQgFdhu8a+nk0hrT9E=";
  };
in
appimageTools.wrapType2 {
  inherit pname version src;
  nativeBuildInputs = [ makeWrapper ];

  extraInstallCommands = ''
    mv $out/bin/xenia-canary $out/bin/.xenia-canary-wrapped
    makeWrapper $out/bin/.xenia-canary-wrapped $out/bin/xenia-canary \
      --unset GIO_EXTRA_MODULES
  '';

  meta = {
    description = "Experimental Xbox 360 emulator";
    homepage = "https://github.com/xenia-canary/xenia-canary";
    license = lib.licenses.bsd3;
    mainProgram = "xenia-canary";
    platforms = [ "x86_64-linux" ];
  };
}
