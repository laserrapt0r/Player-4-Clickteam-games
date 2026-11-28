// App Header chunk (8739): window size, frame rate, flags, player controls.

const FLAG_NAMES = [
  'headingMaximized', 'noHeading', 'fitInsideBars', 'machineIndependentSpeed',
  'resizeDisplay', 'musicOn', 'soundOn', 'dontDisplayMenu',
  'menuBar', 'maximizedOnBoot', 'multiSamples', 'changeResolutionMode',
  'switchToFromFullscreen', 'protected', 'copyright', 'oneFile',
];
const NEW_FLAG_NAMES = [
  'samplesOverFrames', 'relocFiles', 'runFrame', 'playSamplesWhenUnfocused',
  'noMinimizeBox', 'noMaximizeBox', 'noThickFrame', 'doNotCenterFrame',
  'ignoreInputOnScreensaver', 'disableClose', 'hiddenAtStart', 'visualThemes',
  'vsync', 'runWhenMinimized', 'mdi', 'runWhileResizing',
];

export function bitDict(names, value) {
  const out = {};
  names.forEach((n, i) => { out[n] = (value & (1 << i)) !== 0; });
  return out;
}

export function parseAppHeader(r) {
  const header = {};
  header.size = r.i32();
  header.flags = bitDict(FLAG_NAMES, r.u16());
  header.newFlags = bitDict(NEW_FLAG_NAMES, r.u16());
  header.graphicsMode = r.i16();
  header.otherFlags = r.u16();
  header.windowWidth = r.i16();
  header.windowHeight = r.i16();
  // score/lives are stored one's-complemented
  header.initialScore = ~r.u32() | 0;
  header.initialLives = ~r.u32() | 0;
  // Controls (anaconda Controls.read): first the 4 control types, then the
  // 4 key blocks (up, down, left, right, button1-4 as Windows VK codes).
  header.controls = [];
  for (let i = 0; i < 4; i++) header.controls.push({ controlType: r.i16(), keys: null });
  for (const c of header.controls) {
    c.keys = {
      up: r.i16(), down: r.i16(), left: r.i16(), right: r.i16(),
      button1: r.i16(), button2: r.i16(), button3: r.i16(), button4: r.i16(),
    };
  }
  header.borderColor = r.color();
  header.numberOfFrames = r.i32();
  header.frameRate = r.i32();
  header.windowsMenuIndex = r.i32();
  return header;
}
