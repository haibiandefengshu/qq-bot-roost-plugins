// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/chalk/source/vendor/ansi-styles/index.js
var ANSI_BACKGROUND_OFFSET = 10;
var wrapAnsi16 = (offset = 0) => (code) => `\x1B[${code + offset}m`;
var wrapAnsi256 = (offset = 0) => (code) => `\x1B[${38 + offset};5;${code}m`;
var wrapAnsi16m = (offset = 0) => (red, green, blue) => `\x1B[${38 + offset};2;${red};${green};${blue}m`;
var styles = {
  modifier: {
    reset: [0, 0],
    // 21 isn't widely supported and 22 does the same thing
    bold: [1, 22],
    dim: [2, 22],
    italic: [3, 23],
    underline: [4, 24],
    overline: [53, 55],
    inverse: [7, 27],
    hidden: [8, 28],
    strikethrough: [9, 29]
  },
  color: {
    black: [30, 39],
    red: [31, 39],
    green: [32, 39],
    yellow: [33, 39],
    blue: [34, 39],
    magenta: [35, 39],
    cyan: [36, 39],
    white: [37, 39],
    // Bright color
    blackBright: [90, 39],
    gray: [90, 39],
    // Alias of `blackBright`
    grey: [90, 39],
    // Alias of `blackBright`
    redBright: [91, 39],
    greenBright: [92, 39],
    yellowBright: [93, 39],
    blueBright: [94, 39],
    magentaBright: [95, 39],
    cyanBright: [96, 39],
    whiteBright: [97, 39]
  },
  bgColor: {
    bgBlack: [40, 49],
    bgRed: [41, 49],
    bgGreen: [42, 49],
    bgYellow: [43, 49],
    bgBlue: [44, 49],
    bgMagenta: [45, 49],
    bgCyan: [46, 49],
    bgWhite: [47, 49],
    // Bright color
    bgBlackBright: [100, 49],
    bgGray: [100, 49],
    // Alias of `bgBlackBright`
    bgGrey: [100, 49],
    // Alias of `bgBlackBright`
    bgRedBright: [101, 49],
    bgGreenBright: [102, 49],
    bgYellowBright: [103, 49],
    bgBlueBright: [104, 49],
    bgMagentaBright: [105, 49],
    bgCyanBright: [106, 49],
    bgWhiteBright: [107, 49]
  }
};
var modifierNames = Object.keys(styles.modifier);
var foregroundColorNames = Object.keys(styles.color);
var backgroundColorNames = Object.keys(styles.bgColor);
var colorNames = [...foregroundColorNames, ...backgroundColorNames];
function assembleStyles() {
  const codes = /* @__PURE__ */ new Map();
  for (const [groupName, group] of Object.entries(styles)) {
    for (const [styleName, style] of Object.entries(group)) {
      styles[styleName] = {
        open: `\x1B[${style[0]}m`,
        close: `\x1B[${style[1]}m`
      };
      group[styleName] = styles[styleName];
      codes.set(style[0], style[1]);
    }
    Object.defineProperty(styles, groupName, {
      value: group,
      enumerable: false
    });
  }
  Object.defineProperty(styles, "codes", {
    value: codes,
    enumerable: false
  });
  styles.color.close = "\x1B[39m";
  styles.bgColor.close = "\x1B[49m";
  styles.color.ansi = wrapAnsi16();
  styles.color.ansi256 = wrapAnsi256();
  styles.color.ansi16m = wrapAnsi16m();
  styles.bgColor.ansi = wrapAnsi16(ANSI_BACKGROUND_OFFSET);
  styles.bgColor.ansi256 = wrapAnsi256(ANSI_BACKGROUND_OFFSET);
  styles.bgColor.ansi16m = wrapAnsi16m(ANSI_BACKGROUND_OFFSET);
  Object.defineProperties(styles, {
    rgbToAnsi256: {
      value(red, green, blue) {
        if (red === green && green === blue) {
          if (red < 8) {
            return 16;
          }
          if (red > 248) {
            return 231;
          }
          return Math.round((red - 8) / 247 * 24) + 232;
        }
        return 16 + 36 * Math.round(red / 255 * 5) + 6 * Math.round(green / 255 * 5) + Math.round(blue / 255 * 5);
      },
      enumerable: false
    },
    hexToRgb: {
      value(hex) {
        const matches = /[a-f\d]{6}|[a-f\d]{3}/i.exec(hex.toString(16));
        if (!matches) {
          return [0, 0, 0];
        }
        let [colorString] = matches;
        if (colorString.length === 3) {
          colorString = [...colorString].map((character) => character + character).join("");
        }
        const integer = Number.parseInt(colorString, 16);
        return [
          /* eslint-disable no-bitwise */
          integer >> 16 & 255,
          integer >> 8 & 255,
          integer & 255
          /* eslint-enable no-bitwise */
        ];
      },
      enumerable: false
    },
    hexToAnsi256: {
      value: (hex) => styles.rgbToAnsi256(...styles.hexToRgb(hex)),
      enumerable: false
    },
    ansi256ToAnsi: {
      value(code) {
        if (code < 8) {
          return 30 + code;
        }
        if (code < 16) {
          return 90 + (code - 8);
        }
        let red;
        let green;
        let blue;
        if (code >= 232) {
          red = ((code - 232) * 10 + 8) / 255;
          green = red;
          blue = red;
        } else {
          code -= 16;
          const remainder = code % 36;
          red = Math.floor(code / 36) / 5;
          green = Math.floor(remainder / 6) / 5;
          blue = remainder % 6 / 5;
        }
        const value = Math.max(red, green, blue) * 2;
        if (value === 0) {
          return 30;
        }
        let result = 30 + (Math.round(blue) << 2 | Math.round(green) << 1 | Math.round(red));
        if (value === 2) {
          result += 60;
        }
        return result;
      },
      enumerable: false
    },
    rgbToAnsi: {
      value: (red, green, blue) => styles.ansi256ToAnsi(styles.rgbToAnsi256(red, green, blue)),
      enumerable: false
    },
    hexToAnsi: {
      value: (hex) => styles.ansi256ToAnsi(styles.hexToAnsi256(hex)),
      enumerable: false
    }
  });
  return styles;
}
var ansiStyles = assembleStyles();
var ansi_styles_default = ansiStyles;

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/chalk/source/vendor/supports-color/index.js
import process2 from "node:process";
import os from "node:os";
import tty from "node:tty";
function hasFlag(flag, argv = globalThis.Deno ? globalThis.Deno.args : process2.argv) {
  const prefix = flag.startsWith("-") ? "" : flag.length === 1 ? "-" : "--";
  const position = argv.indexOf(prefix + flag);
  const terminatorPosition = argv.indexOf("--");
  return position !== -1 && (terminatorPosition === -1 || position < terminatorPosition);
}
var { env } = process2;
var flagForceColor;
if (hasFlag("no-color") || hasFlag("no-colors") || hasFlag("color=false") || hasFlag("color=never")) {
  flagForceColor = 0;
} else if (hasFlag("color") || hasFlag("colors") || hasFlag("color=true") || hasFlag("color=always")) {
  flagForceColor = 1;
}
function envForceColor() {
  if ("FORCE_COLOR" in env) {
    if (env.FORCE_COLOR === "true") {
      return 1;
    }
    if (env.FORCE_COLOR === "false") {
      return 0;
    }
    return env.FORCE_COLOR.length === 0 ? 1 : Math.min(Number.parseInt(env.FORCE_COLOR, 10), 3);
  }
}
function translateLevel(level) {
  if (level === 0) {
    return false;
  }
  return {
    level,
    hasBasic: true,
    has256: level >= 2,
    has16m: level >= 3
  };
}
function _supportsColor(haveStream, { streamIsTTY, sniffFlags = true } = {}) {
  const noFlagForceColor = envForceColor();
  if (noFlagForceColor !== void 0) {
    flagForceColor = noFlagForceColor;
  }
  const forceColor = sniffFlags ? flagForceColor : noFlagForceColor;
  if (forceColor === 0) {
    return 0;
  }
  if (sniffFlags) {
    if (hasFlag("color=16m") || hasFlag("color=full") || hasFlag("color=truecolor")) {
      return 3;
    }
    if (hasFlag("color=256")) {
      return 2;
    }
  }
  if ("TF_BUILD" in env && "AGENT_NAME" in env) {
    return 1;
  }
  if (haveStream && !streamIsTTY && forceColor === void 0) {
    return 0;
  }
  const min = forceColor || 0;
  if (env.TERM === "dumb") {
    return min;
  }
  if (process2.platform === "win32") {
    const osRelease = os.release().split(".");
    if (Number(osRelease[0]) >= 10 && Number(osRelease[2]) >= 10586) {
      return Number(osRelease[2]) >= 14931 ? 3 : 2;
    }
    return 1;
  }
  if ("CI" in env) {
    if (["GITHUB_ACTIONS", "GITEA_ACTIONS", "CIRCLECI"].some((key) => key in env)) {
      return 3;
    }
    if (["TRAVIS", "APPVEYOR", "GITLAB_CI", "BUILDKITE", "DRONE"].some((sign) => sign in env) || env.CI_NAME === "codeship") {
      return 1;
    }
    return min;
  }
  if ("TEAMCITY_VERSION" in env) {
    return /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.test(env.TEAMCITY_VERSION) ? 1 : 0;
  }
  if (env.COLORTERM === "truecolor") {
    return 3;
  }
  if (env.TERM === "xterm-kitty") {
    return 3;
  }
  if (env.TERM === "xterm-ghostty") {
    return 3;
  }
  if (env.TERM === "wezterm") {
    return 3;
  }
  if ("TERM_PROGRAM" in env) {
    const version = Number.parseInt((env.TERM_PROGRAM_VERSION || "").split(".")[0], 10);
    switch (env.TERM_PROGRAM) {
      case "iTerm.app": {
        return version >= 3 ? 3 : 2;
      }
      case "Apple_Terminal": {
        return 2;
      }
    }
  }
  if (/-256(color)?$/i.test(env.TERM)) {
    return 2;
  }
  if (/^screen|^xterm|^vt100|^vt220|^rxvt|color|ansi|cygwin|linux/i.test(env.TERM)) {
    return 1;
  }
  if ("COLORTERM" in env) {
    return 1;
  }
  return min;
}
function createSupportsColor(stream, options = {}) {
  const level = _supportsColor(stream, {
    streamIsTTY: stream && stream.isTTY,
    ...options
  });
  return translateLevel(level);
}
var supportsColor = {
  stdout: createSupportsColor({ isTTY: tty.isatty(1) }),
  stderr: createSupportsColor({ isTTY: tty.isatty(2) })
};
var supports_color_default = supportsColor;

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/chalk/source/utilities.js
function stringReplaceAll(string, substring, replacer) {
  let index = string.indexOf(substring);
  if (index === -1) {
    return string;
  }
  const substringLength = substring.length;
  let endIndex = 0;
  let returnValue = "";
  do {
    returnValue += string.slice(endIndex, index) + substring + replacer;
    endIndex = index + substringLength;
    index = string.indexOf(substring, endIndex);
  } while (index !== -1);
  returnValue += string.slice(endIndex);
  return returnValue;
}
function stringEncaseCRLFWithFirstIndex(string, prefix, postfix, index) {
  let endIndex = 0;
  let returnValue = "";
  do {
    const gotCR = string[index - 1] === "\r";
    returnValue += string.slice(endIndex, gotCR ? index - 1 : index) + prefix + (gotCR ? "\r\n" : "\n") + postfix;
    endIndex = index + 1;
    index = string.indexOf("\n", endIndex);
  } while (index !== -1);
  returnValue += string.slice(endIndex);
  return returnValue;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/chalk/source/index.js
var { stdout: stdoutColor, stderr: stderrColor } = supports_color_default;
var GENERATOR = /* @__PURE__ */ Symbol("GENERATOR");
var STYLER = /* @__PURE__ */ Symbol("STYLER");
var IS_EMPTY = /* @__PURE__ */ Symbol("IS_EMPTY");
var levelMapping = [
  "ansi",
  "ansi",
  "ansi256",
  "ansi16m"
];
var styles2 = /* @__PURE__ */ Object.create(null);
var applyOptions = (object, options = {}) => {
  if (options.level && !(Number.isInteger(options.level) && options.level >= 0 && options.level <= 3)) {
    throw new Error("The `level` option should be an integer from 0 to 3");
  }
  const colorLevel = stdoutColor ? stdoutColor.level : 0;
  object.level = options.level === void 0 ? colorLevel : options.level;
};
var chalkFactory = (options) => {
  const chalk2 = (...strings) => strings.join(" ");
  applyOptions(chalk2, options);
  Object.setPrototypeOf(chalk2, createChalk.prototype);
  return chalk2;
};
function createChalk(options) {
  return chalkFactory(options);
}
Object.setPrototypeOf(createChalk.prototype, Function.prototype);
for (const [styleName, style] of Object.entries(ansi_styles_default)) {
  styles2[styleName] = {
    get() {
      const builder = createBuilder(this, createStyler(style.open, style.close, this[STYLER]), this[IS_EMPTY]);
      Object.defineProperty(this, styleName, { value: builder });
      return builder;
    }
  };
}
styles2.visible = {
  get() {
    const builder = createBuilder(this, this[STYLER], true);
    Object.defineProperty(this, "visible", { value: builder });
    return builder;
  }
};
var getModelAnsi = (model, level, type, ...arguments_) => {
  if (model === "rgb") {
    if (level === "ansi16m") {
      return ansi_styles_default[type].ansi16m(...arguments_);
    }
    if (level === "ansi256") {
      return ansi_styles_default[type].ansi256(ansi_styles_default.rgbToAnsi256(...arguments_));
    }
    return ansi_styles_default[type].ansi(ansi_styles_default.rgbToAnsi(...arguments_));
  }
  if (model === "hex") {
    return getModelAnsi("rgb", level, type, ...ansi_styles_default.hexToRgb(...arguments_));
  }
  return ansi_styles_default[type][model](...arguments_);
};
var usedModels = ["rgb", "hex", "ansi256"];
for (const model of usedModels) {
  styles2[model] = {
    get() {
      const { level } = this;
      return function(...arguments_) {
        const styler = createStyler(getModelAnsi(model, levelMapping[level], "color", ...arguments_), ansi_styles_default.color.close, this[STYLER]);
        return createBuilder(this, styler, this[IS_EMPTY]);
      };
    }
  };
  const bgModel = "bg" + model[0].toUpperCase() + model.slice(1);
  styles2[bgModel] = {
    get() {
      const { level } = this;
      return function(...arguments_) {
        const styler = createStyler(getModelAnsi(model, levelMapping[level], "bgColor", ...arguments_), ansi_styles_default.bgColor.close, this[STYLER]);
        return createBuilder(this, styler, this[IS_EMPTY]);
      };
    }
  };
}
var proto = Object.defineProperties(() => {
}, {
  ...styles2,
  level: {
    enumerable: true,
    get() {
      return this[GENERATOR].level;
    },
    set(level) {
      this[GENERATOR].level = level;
    }
  }
});
var createStyler = (open, close, parent) => {
  let openAll;
  let closeAll;
  if (parent === void 0) {
    openAll = open;
    closeAll = close;
  } else {
    openAll = parent.openAll + open;
    closeAll = close + parent.closeAll;
  }
  return {
    open,
    close,
    openAll,
    closeAll,
    parent
  };
};
var createBuilder = (self, _styler, _isEmpty) => {
  const builder = (...arguments_) => applyStyle(builder, arguments_.length === 1 ? "" + arguments_[0] : arguments_.join(" "));
  Object.setPrototypeOf(builder, proto);
  builder[GENERATOR] = self;
  builder[STYLER] = _styler;
  builder[IS_EMPTY] = _isEmpty;
  return builder;
};
var applyStyle = (self, string) => {
  if (self.level <= 0 || !string) {
    return self[IS_EMPTY] ? "" : string;
  }
  let styler = self[STYLER];
  if (styler === void 0) {
    return string;
  }
  const { openAll, closeAll } = styler;
  if (string.includes("\x1B")) {
    while (styler !== void 0) {
      string = stringReplaceAll(string, styler.close, styler.open);
      styler = styler.parent;
    }
  }
  const lfIndex = string.indexOf("\n");
  if (lfIndex !== -1) {
    string = stringEncaseCRLFWithFirstIndex(string, closeAll, openAll, lfIndex);
  }
  return openAll + string + closeAll;
};
Object.defineProperties(createChalk.prototype, styles2);
var chalk = createChalk();
var chalkStderr = createChalk({ level: stderrColor ? stderrColor.level : 0 });
var source_default = chalk;

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/logger.js
import { performance } from "node:perf_hooks";
import { format } from "node:util";

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/log-level.js
var LogLevel = {
  DEBUG: "debug",
  INFO: "info",
  WARN: "warn",
  ERROR: "error",
  SILENT: "silent"
};
var LOG_LEVEL_NAMES = {
  debug: "DEBUG",
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
  silent: "OFF"
};
var LEGACY_NUMERIC = {
  0: "debug",
  1: "info",
  2: "warn",
  3: "error",
  4: "silent"
};
var NAME_TO_LEVEL = {
  trace: "debug",
  debug: "debug",
  info: "info",
  mark: "info",
  warn: "warn",
  error: "error",
  fatal: "error",
  silent: "silent",
  off: "silent"
};
var LEVEL_RANK = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 4
};
var LEVEL_TO_LOG4JS = {
  debug: "debug",
  info: "info",
  warn: "warn",
  error: "error",
  silent: "off"
};
function isLogLevel(value) {
  return typeof value === "string" && value in LEVEL_RANK;
}
function isLogLevelEnabled(messageLevel, threshold) {
  return LEVEL_RANK[messageLevel] >= LEVEL_RANK[threshold];
}
function parseLogLevel(input, fallback = LogLevel.INFO) {
  if (input == null || input === "")
    return fallback;
  if (isLogLevel(input))
    return input;
  if (typeof input === "number" && Number.isFinite(input)) {
    return LEGACY_NUMERIC[Math.trunc(input)] ?? fallback;
  }
  if (typeof input === "string") {
    const key = input.trim().toLowerCase();
    if (key in NAME_TO_LEVEL)
      return NAME_TO_LEVEL[key];
  }
  return fallback;
}
function toLogLevelName(input, fallback = LogLevel.INFO) {
  return parseLogLevel(input, fallback);
}
function toLog4jsLevel(input, fallback = LogLevel.INFO) {
  return LEVEL_TO_LOG4JS[parseLogLevel(input, fallback)];
}
function logLevelFromLog4js(level, fallback = LogLevel.INFO) {
  return parseLogLevel(level, fallback);
}
function isValidLogLevelInput(input) {
  if (input == null || input === "")
    return false;
  if (isLogLevel(input))
    return true;
  if (typeof input === "number" && Number.isFinite(input)) {
    return Math.trunc(input) in LEGACY_NUMERIC;
  }
  if (typeof input === "string") {
    return input.trim().toLowerCase() in NAME_TO_LEVEL;
  }
  return false;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/ansi-regex/index.js
function ansiRegex({ onlyFirst = false } = {}) {
  const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";
  const osc = `(?:\\u001B\\][^\\u0007\\u001B\\u009C]*${ST})`;
  const csi = "[\\u001B\\u009B][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]";
  const pattern = `${osc}|${csi}`;
  return new RegExp(pattern, onlyFirst ? void 0 : "g");
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/strip-ansi/index.js
var regex = ansiRegex();
function stripAnsi(string) {
  if (typeof string !== "string") {
    throw new TypeError(`Expected a \`string\`, got \`${typeof string}\``);
  }
  if (!string.includes("\x1B") && !string.includes("\x9B")) {
    return string;
  }
  return string.replace(regex, "");
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/get-east-asian-width/lookup-data.js
var ambiguousMinimalCodePoint = 161;
var ambiguousMaximumCodePoint = 1114109;
var ambiguousRanges = [161, 161, 164, 164, 167, 168, 170, 170, 173, 174, 176, 180, 182, 186, 188, 191, 198, 198, 208, 208, 215, 216, 222, 225, 230, 230, 232, 234, 236, 237, 240, 240, 242, 243, 247, 250, 252, 252, 254, 254, 257, 257, 273, 273, 275, 275, 283, 283, 294, 295, 299, 299, 305, 307, 312, 312, 319, 322, 324, 324, 328, 331, 333, 333, 338, 339, 358, 359, 363, 363, 462, 462, 464, 464, 466, 466, 468, 468, 470, 470, 472, 472, 474, 474, 476, 476, 593, 593, 609, 609, 708, 708, 711, 711, 713, 715, 717, 717, 720, 720, 728, 731, 733, 733, 735, 735, 768, 879, 913, 929, 931, 937, 945, 961, 963, 969, 1025, 1025, 1040, 1103, 1105, 1105, 8208, 8208, 8211, 8214, 8216, 8217, 8220, 8221, 8224, 8226, 8228, 8231, 8240, 8240, 8242, 8243, 8245, 8245, 8251, 8251, 8254, 8254, 8308, 8308, 8319, 8319, 8321, 8324, 8364, 8364, 8451, 8451, 8453, 8453, 8457, 8457, 8467, 8467, 8470, 8470, 8481, 8482, 8486, 8486, 8491, 8491, 8531, 8532, 8539, 8542, 8544, 8555, 8560, 8569, 8585, 8585, 8592, 8601, 8632, 8633, 8658, 8658, 8660, 8660, 8679, 8679, 8704, 8704, 8706, 8707, 8711, 8712, 8715, 8715, 8719, 8719, 8721, 8721, 8725, 8725, 8730, 8730, 8733, 8736, 8739, 8739, 8741, 8741, 8743, 8748, 8750, 8750, 8756, 8759, 8764, 8765, 8776, 8776, 8780, 8780, 8786, 8786, 8800, 8801, 8804, 8807, 8810, 8811, 8814, 8815, 8834, 8835, 8838, 8839, 8853, 8853, 8857, 8857, 8869, 8869, 8895, 8895, 8978, 8978, 9312, 9449, 9451, 9547, 9552, 9587, 9600, 9615, 9618, 9621, 9632, 9633, 9635, 9641, 9650, 9651, 9654, 9655, 9660, 9661, 9664, 9665, 9670, 9672, 9675, 9675, 9678, 9681, 9698, 9701, 9711, 9711, 9733, 9734, 9737, 9737, 9742, 9743, 9756, 9756, 9758, 9758, 9792, 9792, 9794, 9794, 9824, 9825, 9827, 9829, 9831, 9834, 9836, 9837, 9839, 9839, 9886, 9887, 9919, 9919, 9926, 9933, 9935, 9939, 9941, 9953, 9955, 9955, 9960, 9961, 9963, 9969, 9972, 9972, 9974, 9977, 9979, 9980, 9982, 9983, 10045, 10045, 10102, 10111, 11094, 11097, 12872, 12879, 57344, 63743, 65024, 65039, 65533, 65533, 127232, 127242, 127248, 127277, 127280, 127337, 127344, 127373, 127375, 127376, 127387, 127404, 917760, 917999, 983040, 1048573, 1048576, 1114109];
var fullwidthMinimalCodePoint = 12288;
var fullwidthMaximumCodePoint = 65510;
var fullwidthRanges = [12288, 12288, 65281, 65376, 65504, 65510];
var wideMinimalCodePoint = 4352;
var wideMaximumCodePoint = 262141;
var wideRanges = [4352, 4447, 8986, 8987, 9001, 9002, 9193, 9196, 9200, 9200, 9203, 9203, 9725, 9726, 9748, 9749, 9776, 9783, 9800, 9811, 9855, 9855, 9866, 9871, 9875, 9875, 9889, 9889, 9898, 9899, 9917, 9918, 9924, 9925, 9934, 9934, 9940, 9940, 9962, 9962, 9970, 9971, 9973, 9973, 9978, 9978, 9981, 9981, 9989, 9989, 9994, 9995, 10024, 10024, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10133, 10135, 10160, 10160, 10175, 10175, 11035, 11036, 11088, 11088, 11093, 11093, 11904, 11929, 11931, 12019, 12032, 12245, 12272, 12287, 12289, 12350, 12353, 12438, 12441, 12543, 12549, 12591, 12593, 12686, 12688, 12773, 12783, 12830, 12832, 12871, 12880, 42124, 42128, 42182, 43360, 43388, 44032, 55203, 63744, 64255, 65040, 65049, 65072, 65106, 65108, 65126, 65128, 65131, 94176, 94180, 94192, 94198, 94208, 101589, 101631, 101662, 101760, 101874, 110576, 110579, 110581, 110587, 110589, 110590, 110592, 110882, 110898, 110898, 110928, 110930, 110933, 110933, 110948, 110951, 110960, 111355, 119552, 119638, 119648, 119670, 126980, 126980, 127183, 127183, 127374, 127374, 127377, 127386, 127488, 127490, 127504, 127547, 127552, 127560, 127568, 127569, 127584, 127589, 127744, 127776, 127789, 127797, 127799, 127868, 127870, 127891, 127904, 127946, 127951, 127955, 127968, 127984, 127988, 127988, 127992, 128062, 128064, 128064, 128066, 128252, 128255, 128317, 128331, 128334, 128336, 128359, 128378, 128378, 128405, 128406, 128420, 128420, 128507, 128591, 128640, 128709, 128716, 128716, 128720, 128722, 128725, 128728, 128732, 128735, 128747, 128748, 128756, 128764, 128992, 129003, 129008, 129008, 129292, 129338, 129340, 129349, 129351, 129535, 129648, 129660, 129664, 129674, 129678, 129734, 129736, 129736, 129741, 129756, 129759, 129770, 129775, 129784, 131072, 196605, 196608, 262141];

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/get-east-asian-width/utilities.js
var isInRange = (ranges, codePoint) => {
  let low = 0;
  let high = Math.floor(ranges.length / 2) - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const i = mid * 2;
    if (codePoint < ranges[i]) {
      high = mid - 1;
    } else if (codePoint > ranges[i + 1]) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
};

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/get-east-asian-width/lookup.js
var commonCjkCodePoint = 19968;
var [wideFastPathStart, wideFastPathEnd] = /* @__PURE__ */ findWideFastPathRange(wideRanges);
function findWideFastPathRange(ranges) {
  let fastPathStart = ranges[0];
  let fastPathEnd = ranges[1];
  for (let index = 0; index < ranges.length; index += 2) {
    const start = ranges[index];
    const end = ranges[index + 1];
    if (commonCjkCodePoint >= start && commonCjkCodePoint <= end) {
      return [start, end];
    }
    if (end - start > fastPathEnd - fastPathStart) {
      fastPathStart = start;
      fastPathEnd = end;
    }
  }
  return [fastPathStart, fastPathEnd];
}
var isAmbiguous = (codePoint) => {
  if (codePoint < ambiguousMinimalCodePoint || codePoint > ambiguousMaximumCodePoint) {
    return false;
  }
  return isInRange(ambiguousRanges, codePoint);
};
var isFullWidth = (codePoint) => {
  if (codePoint < fullwidthMinimalCodePoint || codePoint > fullwidthMaximumCodePoint) {
    return false;
  }
  return isInRange(fullwidthRanges, codePoint);
};
var isWide = (codePoint) => {
  if (codePoint >= wideFastPathStart && codePoint <= wideFastPathEnd) {
    return true;
  }
  if (codePoint < wideMinimalCodePoint || codePoint > wideMaximumCodePoint) {
    return false;
  }
  return isInRange(wideRanges, codePoint);
};

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/get-east-asian-width/index.js
function validate(codePoint) {
  if (!Number.isSafeInteger(codePoint)) {
    throw new TypeError(`Expected a code point, got \`${typeof codePoint}\`.`);
  }
}
function eastAsianWidth(codePoint, { ambiguousAsWide = false } = {}) {
  validate(codePoint);
  if (isFullWidth(codePoint) || isWide(codePoint) || ambiguousAsWide && isAmbiguous(codePoint)) {
    return 2;
  }
  return 1;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/string-width/index.js
var segmenter = new Intl.Segmenter();
var zeroWidthClusterRegex = new RegExp("^(?:\\p{Default_Ignorable_Code_Point}|\\p{Control}|\\p{Format}|\\p{Nonspacing_Mark}|\\p{Enclosing_Mark}|\\p{Surrogate})+$", "v");
var leadingNonPrintingRegex = new RegExp("^[\\p{Default_Ignorable_Code_Point}\\p{Control}\\p{Format}\\p{Nonspacing_Mark}\\p{Enclosing_Mark}\\p{Surrogate}]+", "v");
var spacingMarkRegex = new RegExp("\\p{Spacing_Mark}", "v");
var rgiEmojiRegex = new RegExp("^\\p{RGI_Emoji}$", "v");
var unqualifiedKeycapRegex = /^[\d#*]\u20E3$/;
var extendedPictographicRegex = new RegExp("\\p{Extended_Pictographic}", "gu");
function isDoubleWidthNonRgiEmojiSequence(segment) {
  if (segment.length > 50) {
    return false;
  }
  if (unqualifiedKeycapRegex.test(segment)) {
    return true;
  }
  if (segment.includes("\u200D")) {
    const pictographics = segment.match(extendedPictographicRegex);
    return pictographics !== null && pictographics.length >= 2;
  }
  return false;
}
function baseVisible(segment) {
  return segment.replace(leadingNonPrintingRegex, "");
}
function isZeroWidthCluster(segment) {
  return zeroWidthClusterRegex.test(segment);
}
function isHangulLeadingJamo(codePoint) {
  return codePoint >= 4352 && codePoint <= 4447 || codePoint >= 43360 && codePoint <= 43388;
}
function isHangulVowelJamo(codePoint) {
  return codePoint >= 4448 && codePoint <= 4519 || codePoint >= 55216 && codePoint <= 55238;
}
function isHangulTrailingJamo(codePoint) {
  return codePoint >= 4520 && codePoint <= 4607 || codePoint >= 55243 && codePoint <= 55291;
}
function isHangulJamo(codePoint) {
  return isHangulLeadingJamo(codePoint) || isHangulVowelJamo(codePoint) || isHangulTrailingJamo(codePoint);
}
function hangulClusterWidth(visibleSegment, eastAsianWidthOptions) {
  const codePoints = [];
  for (const character of visibleSegment) {
    if (zeroWidthClusterRegex.test(character)) {
      continue;
    }
    codePoints.push(character.codePointAt(0));
  }
  if (codePoints.length === 0) {
    return void 0;
  }
  let width = 0;
  for (let index = 0; index < codePoints.length; index++) {
    const codePoint = codePoints[index];
    if (!isHangulJamo(codePoint)) {
      if (width === 0) {
        return void 0;
      }
      for (let remaining = index; remaining < codePoints.length; remaining++) {
        width += eastAsianWidth(codePoints[remaining], eastAsianWidthOptions);
      }
      return width;
    }
    if (isHangulLeadingJamo(codePoint) && isHangulVowelJamo(codePoints[index + 1])) {
      width += 2;
      index += isHangulTrailingJamo(codePoints[index + 2]) ? 2 : 1;
      continue;
    }
    width += eastAsianWidth(codePoint, eastAsianWidthOptions);
  }
  return width;
}
function trailingWidth(visibleSegment, eastAsianWidthOptions) {
  let extra = 0;
  let first = true;
  for (const character of visibleSegment) {
    if (first) {
      first = false;
      continue;
    }
    if (spacingMarkRegex.test(character) || character >= "\uFF00" && character <= "\uFFEF") {
      extra += eastAsianWidth(character.codePointAt(0), eastAsianWidthOptions);
    }
  }
  return extra;
}
function stringWidth(input, options = {}) {
  if (typeof input !== "string" || input.length === 0) {
    return 0;
  }
  const {
    ambiguousIsNarrow = true,
    countAnsiEscapeCodes = false
  } = options;
  let string = input;
  if (!countAnsiEscapeCodes && (string.includes("\x1B") || string.includes("\x9B"))) {
    string = stripAnsi(string);
  }
  if (string.length === 0) {
    return 0;
  }
  if (/^[\u0020-\u007E]*$/.test(string)) {
    return string.length;
  }
  let width = 0;
  const eastAsianWidthOptions = { ambiguousAsWide: !ambiguousIsNarrow };
  for (const { segment } of segmenter.segment(string)) {
    if (isZeroWidthCluster(segment)) {
      continue;
    }
    if (rgiEmojiRegex.test(segment) || isDoubleWidthNonRgiEmojiSequence(segment)) {
      width += 2;
      continue;
    }
    const visibleSegment = baseVisible(segment);
    const hangulWidth = hangulClusterWidth(visibleSegment, eastAsianWidthOptions);
    if (hangulWidth !== void 0) {
      width += hangulWidth;
      continue;
    }
    const codePoint = visibleSegment.codePointAt(0);
    width += eastAsianWidth(codePoint, eastAsianWidthOptions);
    width += trailingWidth(visibleSegment, eastAsianWidthOptions);
  }
  return width;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/terminal-width.js
function stripAnsi2(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}
function displayWidth(text) {
  return stringWidth(text);
}
function padDisplayEnd(text, targetWidth) {
  const gap = targetWidth - displayWidth(text);
  return gap > 0 ? text + " ".repeat(gap) : text;
}
function padDisplayStart(text, targetWidth) {
  const gap = targetWidth - displayWidth(text);
  return gap > 0 ? " ".repeat(gap) + text : text;
}
function truncateDisplayEnd(text, maxWidth) {
  if (maxWidth <= 0)
    return "";
  if (displayWidth(text) <= maxWidth)
    return text;
  if (maxWidth <= 1)
    return "\u2026";
  let result = "";
  for (const ch of stripAnsi2(text)) {
    const candidate = result + ch;
    if (displayWidth(candidate) > maxWidth - 1)
      break;
    result = candidate;
  }
  return result + "\u2026";
}
function wrapDisplayText(text, maxWidth) {
  if (maxWidth <= 0 || displayWidth(text) <= maxWidth)
    return [text];
  const lines = [];
  let current = "";
  for (const ch of text) {
    const candidate = current + ch;
    if (displayWidth(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current)
      lines.push(current);
    current = ch;
  }
  if (current)
    lines.push(current);
  return lines.length > 0 ? lines : [text];
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/log-table.js
function hasAnsi(text) {
  return stripAnsi2(text) !== text;
}
function cellText(value, zeroDot) {
  if (value === void 0 || value === null || value === "")
    return source_default.dim("\xB7");
  if (value === "-" || value === 0 || value === "0") {
    return zeroDot ? source_default.dim("\xB7") : source_default.dim("-");
  }
  const n = Number(value);
  if (!Number.isNaN(n) && n > 0)
    return source_default.green(String(n));
  return String(value);
}
function plainCell(value) {
  if (value === void 0 || value === null || value === "")
    return "-";
  return String(value);
}
function computeWidths(columns, rows, totalsRow, maxWidths) {
  const allRows = totalsRow ? [...rows, totalsRow] : rows;
  return columns.map((col) => {
    const candidates = [
      displayWidth(col.header),
      ...allRows.map((row) => {
        const raw = row[col.key];
        const text = raw === "-" || raw === "\xB7" ? "\xB7" : String(raw ?? "-");
        return displayWidth(text);
      })
    ];
    const natural = Math.max(...candidates);
    const cap = maxWidths?.[col.key];
    if (cap != null)
      return cap;
    return natural;
  });
}
function padCell(text, width, align = "left") {
  const fitted = displayWidth(text) > width ? truncateDisplayEnd(text, width) : text;
  return align === "right" ? padDisplayStart(fitted, width) : padDisplayEnd(fitted, width);
}
function formatPlainRow(columns, widths, record) {
  return columns.map((col, index) => padCell(plainCell(record[col.key]), widths[index], col.align)).join("  ");
}
function formatBoxRow(columns, widths, record, zeroDot, isFooter, options = {}) {
  const { plainValues = false, dimFirstColumn = false } = options;
  const firstKey = columns[0]?.key;
  const cells = columns.map((col, index) => {
    const raw = record[col.key];
    let text;
    if (isFooter && col.key === "plugin") {
      text = source_default.bold.dim(String(raw ?? "\u5408\u8BA1"));
    } else if (isFooter) {
      const n = typeof raw === "number" ? raw : Number(raw);
      text = !Number.isNaN(n) && n > 0 ? source_default.bold.yellow(String(raw)) : source_default.dim("\xB7");
    } else if (plainValues) {
      const str = raw === void 0 || raw === null ? "" : String(raw);
      if (dimFirstColumn && col.key === firstKey && str !== "") {
        text = source_default.dim(str);
      } else if (str === "") {
        text = "";
      } else {
        text = hasAnsi(str) ? str : source_default.white(str);
      }
    } else {
      text = cellText(raw, zeroDot);
    }
    const padded = padCell(text, widths[index], col.align);
    return ` ${padded} `;
  });
  return source_default.dim("\u2502") + cells.join(source_default.dim("\u2502")) + source_default.dim("\u2502");
}
function formatBoxBorder(widths, kind) {
  const segments = widths.map((w) => "\u2500".repeat(w + 2));
  const join = kind === "top" ? source_default.dim("\u252C") : kind === "mid" ? source_default.dim("\u253C") : source_default.dim("\u2534");
  const left = kind === "top" ? source_default.dim("\u256D") : kind === "mid" ? source_default.dim("\u251C") : source_default.dim("\u2570");
  const right = kind === "top" ? source_default.dim("\u256E") : kind === "mid" ? source_default.dim("\u2524") : source_default.dim("\u256F");
  return left + segments.join(join) + right;
}
function formatLogTable(columns, rows, options = {}) {
  if (columns.length === 0)
    return source_default.dim("(empty table)");
  if (rows.length === 0)
    return source_default.dim("(empty table)");
  const { style = "box", title, totalsRow, zeroDot = true, hideHeader = false, plainValues = false, dimFirstColumn = false, maxWidths, sectionBreaks } = options;
  const widths = computeWidths(columns, rows, totalsRow, maxWidths);
  const rowOptions = { plainValues, dimFirstColumn };
  if (style === "plain") {
    const header = formatPlainRow(columns, widths, Object.fromEntries(columns.map((c) => [c.key, c.header])));
    const separator = widths.map((w) => "-".repeat(w)).join("  ");
    const body = rows.map((row) => formatPlainRow(columns, widths, row)).join("\n");
    const footer = totalsRow ? `
${formatPlainRow(columns, widths, totalsRow)}` : "";
    const head = title ? `${title}
` : "";
    return `${head}${header}
${separator}
${body}${footer}`;
  }
  const headerCells = columns.map((col, index) => {
    const text = source_default.bold.dim(col.header);
    return ` ${padCell(text, widths[index])} `;
  });
  const headerRow = source_default.dim("\u2502") + headerCells.join(source_default.dim("\u2502")) + source_default.dim("\u2502");
  const lines = [];
  if (title)
    lines.push(source_default.bold.cyan(title));
  lines.push(formatBoxBorder(widths, "top"));
  if (!hideHeader) {
    lines.push(headerRow);
    lines.push(formatBoxBorder(widths, "mid"));
  }
  for (let i = 0; i < rows.length; i++) {
    lines.push(formatBoxRow(columns, widths, rows[i], zeroDot, false, rowOptions));
    if (sectionBreaks?.includes(i)) {
      lines.push(formatBoxBorder(widths, "mid"));
    }
  }
  if (totalsRow) {
    lines.push(formatBoxBorder(widths, "mid"));
    lines.push(formatBoxRow(columns, widths, totalsRow, zeroDot, true, rowOptions));
  }
  lines.push(formatBoxBorder(widths, "bottom"));
  return lines.join("\n");
}
function formatLogKvTable(rows, options = {}) {
  if (rows.length === 0)
    return source_default.dim("(empty table)");
  const { title, sectionBreaks, maxValueWidth } = options;
  return formatLogTable([
    { key: "label", header: "" },
    { key: "value", header: "" }
  ], rows, {
    title,
    hideHeader: true,
    plainValues: true,
    dimFirstColumn: true,
    zeroDot: false,
    sectionBreaks,
    maxWidths: maxValueWidth != null ? { value: maxValueWidth } : void 0
  });
}
function buildLogTableTotalsRow(columns, rows, label = "\u5408\u8BA1") {
  const totals = { plugin: label };
  for (const col of columns) {
    if (col.key === "plugin")
      continue;
    let sum = 0;
    let hasNumber = false;
    for (const row of rows) {
      const v = row[col.key];
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isNaN(n) && n > 0) {
        sum += n;
        hasNumber = true;
      }
    }
    totals[col.key] = hasNumber ? sum : 0;
  }
  return totals;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/log-panel.js
var DEFAULT_WIDTH = 72;
var DEFAULT_LABEL_WIDTH = 8;
function formatLogPanel(title, lines, options = {}) {
  const width = options.width ?? DEFAULT_WIDTH;
  const labelWidth = options.labelWidth ?? DEFAULT_LABEL_WIDTH;
  const blocks = [];
  if (title) {
    const titleDecorated = source_default.bold.cyan(` ${title} `);
    const titleW = displayWidth(title) + 2;
    const dashTotal = Math.max(0, width - titleW);
    const dashLeft = Math.floor(dashTotal / 2);
    const dashRight = dashTotal - dashLeft;
    blocks.push(source_default.dim("\u2550".repeat(dashLeft)) + titleDecorated + source_default.dim("\u2550".repeat(dashRight)));
  }
  for (const line of lines) {
    if (!line.label) {
      blocks.push(`  ${source_default.white(line.value)}`);
      continue;
    }
    const label = source_default.dim(padDisplayEnd(line.label, labelWidth));
    blocks.push(`  ${label}  ${source_default.white(line.value)}`);
  }
  return blocks.join("\n");
}
function formatLogSection(title, width = DEFAULT_WIDTH) {
  const text = ` ${title} `;
  const dashes = Math.max(4, width - displayWidth(text));
  return source_default.dim(`\u2500\u2500${text}${"\u2500".repeat(dashes)}`);
}
function formatChipList(items, separator = " \xB7 ") {
  if (items.length === 0)
    return source_default.dim("(none)");
  return items.map((s) => source_default.cyan(s)).join(separator);
}
function wrapCommaSeparated(text, maxWidth) {
  if (maxWidth <= 0 || displayWidth(text) <= maxWidth)
    return [text];
  const parts = text.split(/,\s*/).filter((p) => p.length > 0);
  const lines = [];
  let current = "";
  for (const part of parts) {
    const candidate = current ? `${current}, ${part}` : part;
    if (displayWidth(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current)
      lines.push(current);
    current = part;
  }
  if (current)
    lines.push(current);
  return lines.length > 0 ? lines : [text];
}
function formatChipListLinesRaw(items, perLine = 7, separator = " \xB7 ") {
  if (items.length === 0)
    return source_default.dim("(none)");
  const lines = [];
  for (let i = 0; i < items.length; i += perLine) {
    lines.push(items.slice(i, i + perLine).join(separator));
  }
  return lines.join("\n");
}
function formatChipListLines(items, perLine = 7, separator = " \xB7 ") {
  if (items.length === 0)
    return source_default.dim("(none)");
  const lines = [];
  for (let i = 0; i < items.length; i += perLine) {
    lines.push(formatChipList(items.slice(i, i + perLine), separator));
  }
  return lines.join("\n");
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/logger.js
var LOG_LEVEL_COLORS = {
  debug: source_default.gray,
  info: source_default.blue,
  warn: source_default.yellow,
  error: source_default.red,
  silent: source_default.gray
};
var NAME_COLORS = [
  source_default.cyan,
  source_default.magenta,
  source_default.green,
  source_default.yellow,
  source_default.blue,
  source_default.red
];
var LogSanitizer = class {
  static ANSI_REGEX = /\x1b\[[0-9;]*[mGKHF]/g;
  static SENSITIVE_PATTERNS = [
    /password['\s]*[:=]['\s]*([^'\s,}]+)/gi,
    /token['\s]*[:=]['\s]*([^'\s,}]+)/gi,
    /key['\s]*[:=]['\s]*([^'\s,}]+)/gi,
    /secret['\s]*[:=]['\s]*([^'\s,}]+)/gi,
    /apikey['\s]*[:=]['\s]*([^'\s,}]+)/gi
  ];
  /**
   * 移除ANSI转义序列
   */
  static removeAnsi(message) {
    return message.replace(this.ANSI_REGEX, "");
  }
  /**
   * 脱敏敏感信息
   */
  static maskSensitive(message) {
    let sanitized = message;
    for (const pattern of this.SENSITIVE_PATTERNS) {
      sanitized = sanitized.replace(pattern, (match, value) => {
        const masked = value.length > 4 ? value.substring(0, 2) + "*".repeat(value.length - 4) + value.substring(value.length - 2) : "*".repeat(value.length);
        return match.replace(value, masked);
      });
    }
    return sanitized;
  }
};
var DefaultFormatter = class {
  nameColorMap = /* @__PURE__ */ new Map();
  colorIndex = 0;
  maxCacheSize = 1e3;
  // 可自定义的颜色配置
  levelColors;
  nameColors;
  dateColor;
  constructor(colorOptions) {
    this.levelColors = {
      ...LOG_LEVEL_COLORS,
      ...colorOptions?.levelColors
    };
    if (colorOptions?.nameColor) {
      this.nameColors = Array.isArray(colorOptions.nameColor) ? colorOptions.nameColor : [colorOptions.nameColor];
    } else {
      this.nameColors = NAME_COLORS;
    }
    this.dateColor = colorOptions?.dateColor ?? source_default.gray;
  }
  getNameColor(name) {
    if (!this.nameColorMap.has(name)) {
      if (this.nameColorMap.size >= this.maxCacheSize) {
        const entries = Array.from(this.nameColorMap.entries());
        this.nameColorMap.clear();
        for (const [key, value] of entries.slice(-500)) {
          this.nameColorMap.set(key, value);
        }
      }
      this.nameColorMap.set(name, this.nameColors[this.colorIndex % this.nameColors.length]);
      this.colorIndex++;
    }
    return this.nameColorMap.get(name);
  }
  format(entry) {
    const { name, message, timestamp, error: error2 } = entry;
    const level = parseLogLevel(entry.level);
    const pad = (value, length = 2) => String(value).padStart(length, "0");
    const time2 = `${pad(timestamp.getHours())}:${pad(timestamp.getMinutes())}:${pad(timestamp.getSeconds())}.${pad(timestamp.getMilliseconds(), 3)}`;
    const dateStr = this.dateColor(`[${time2}]`);
    const levelName = LOG_LEVEL_NAMES[level];
    const levelStr = this.levelColors[level](`[${levelName}]`);
    const category = displayLogCategory(name);
    const nameStr = category ? ` ${this.getNameColor(category)(`[${category}]`)}` : "";
    let result = `${dateStr}${levelStr}${nameStr} ${message}`;
    if (level === LogLevel.ERROR && error2 && error2.stack) {
      result += "\n" + this.levelColors[level](error2.stack);
    }
    return result;
  }
};
function displayLogCategory(name) {
  if (!name || name === "Zhin")
    return "";
  return name.replace(/^Zhin:/u, "");
}
var ConsoleTransport = class {
  securityOptions;
  constructor(securityOptions) {
    this.securityOptions = securityOptions;
  }
  write(formatted) {
    let output = formatted;
    const removeAnsi = this.securityOptions?.removeAnsi ?? false;
    const maskSensitive = this.securityOptions?.maskSensitive ?? false;
    if (removeAnsi) {
      output = LogSanitizer.removeAnsi(output);
    }
    if (maskSensitive) {
      output = LogSanitizer.maskSensitive(output);
    }
    console.log(output);
  }
};
var FileTransport = class {
  stream;
  securityOptions;
  constructor(stream, securityOptions) {
    this.stream = stream;
    this.securityOptions = securityOptions;
  }
  write(formatted) {
    let output = formatted;
    const removeAnsi = this.securityOptions?.removeAnsi ?? true;
    const maskSensitive = this.securityOptions?.maskSensitive ?? true;
    if (removeAnsi) {
      output = LogSanitizer.removeAnsi(output);
    }
    if (maskSensitive) {
      output = LogSanitizer.maskSensitive(output);
    }
    this.stream.write(output + "\n");
  }
};
var StreamTransport = class {
  stream;
  securityOptions;
  constructor(stream, securityOptions) {
    this.stream = stream;
    this.securityOptions = securityOptions;
  }
  write(formatted) {
    let output = formatted;
    const removeAnsi = this.securityOptions?.removeAnsi ?? false;
    const maskSensitive = this.securityOptions?.maskSensitive ?? false;
    if (removeAnsi) {
      output = LogSanitizer.removeAnsi(output);
    }
    if (maskSensitive) {
      output = LogSanitizer.maskSensitive(output);
    }
    this.stream.write(output + "\n");
  }
};
var Logger = class _Logger {
  level = LogLevel.INFO;
  formatter = new DefaultFormatter();
  transports = [new ConsoleTransport()];
  timers = /* @__PURE__ */ new Map();
  childLoggers = /* @__PURE__ */ new Map();
  #parent;
  #name;
  // 🔧 性能配置
  maxChildLoggers;
  maxTimers;
  constructor(parent, name, options = {}) {
    this.#name = name;
    this.#parent = parent;
    this.maxChildLoggers = options.performance?.maxChildLoggers ?? 1e3;
    this.maxTimers = options.performance?.maxTimers ?? 100;
    this.setOptions(options);
  }
  get name() {
    return this.#name;
  }
  set name(name) {
    this.#name = name;
  }
  /**
   * 设置日志级别
   * @param level
   * @param recursive 是否同时设置所有子 Logger 的级别
   */
  setLevel(level, recursive = false) {
    this.level = parseLogLevel(level);
    if (recursive) {
      const maxDepth = 50;
      this.setLevelRecursive(this.level, 0, maxDepth);
    }
  }
  /**
   * 递归设置级别，带深度检查
   */
  setLevelRecursive(level, currentDepth, maxDepth) {
    if (currentDepth >= maxDepth) {
      console.warn(`[Logger] \u9012\u5F52\u6DF1\u5EA6\u8D85\u8FC7${maxDepth}\uFF0C\u505C\u6B62\u9012\u5F52\u8BBE\u7F6E`);
      return;
    }
    for (const childLogger of this.childLoggers.values()) {
      childLogger.level = level;
      childLogger.setLevelRecursive(level, currentDepth + 1, maxDepth);
    }
  }
  /**
   * 获取当前日志级别
   */
  getLevel() {
    return this.level;
  }
  /**
   * 检查指定级别是否启用
   */
  isLevelEnabled(level) {
    return isLogLevelEnabled(parseLogLevel(level), this.level);
  }
  /**
   * 添加输出器
   * @param transport
   * @param recursive 是否同时添加到所有子 Logger
   */
  addTransport(transport, recursive = false) {
    this.transports.push(transport);
    if (recursive) {
      for (const childLogger of this.childLoggers.values()) {
        childLogger.addTransport(transport, recursive);
      }
    }
  }
  /**
   * 移除输出器
   * @param transport
   * @param recursive 是否同时从所有子 Logger 移除
   */
  removeTransport(transport, recursive = false) {
    const index = this.transports.indexOf(transport);
    if (index > -1) {
      this.transports.splice(index, 1);
    }
    if (recursive) {
      for (const childLogger of this.childLoggers.values()) {
        childLogger.removeTransport(transport, recursive);
      }
    }
  }
  /**
   * 设置格式化器
   * @param formatter
   * @param recursive 是否同时设置所有子 Logger 的格式化器
   */
  setFormatter(formatter, recursive = false) {
    this.formatter = formatter;
    if (recursive) {
      for (const childLogger of this.childLoggers.values()) {
        childLogger.setFormatter(formatter, recursive);
      }
    }
  }
  hasLogger(name) {
    return this.childLoggers.has(name);
  }
  /**
   * 获取或创建子 Logger
   * @param namespace 子命名空间
   * @param options 可选配置，会覆盖从父级继承的配置
   */
  getLogger(namespace, options) {
    this.checkChildLoggerLimit();
    if (!this.childLoggers.has(namespace)) {
      const childName = this.#parent === null ? namespace : this.name ? `${this.name}:${namespace}` : namespace;
      const childLogger = new _Logger(this, childName, options ?? {});
      this.childLoggers.set(namespace, childLogger);
    }
    return this.childLoggers.get(namespace);
  }
  /**
   * 检查并清理过多的子Logger
   */
  checkChildLoggerLimit() {
    if (this.childLoggers.size >= this.maxChildLoggers) {
      const entries = Array.from(this.childLoggers.entries());
      const toRemove = Math.floor(this.maxChildLoggers * 0.1);
      for (let i = 0; i < toRemove; i++) {
        const [key] = entries[i];
        this.childLoggers.delete(key);
      }
      console.warn(`[Logger] \u6E05\u7406\u4E86${toRemove}\u4E2A\u5B50Logger\uFF0C\u5F53\u524D\u6570\u91CF: ${this.childLoggers.size}`);
    }
  }
  setLogger(name, options) {
    if (this.childLoggers.has(name)) {
      this.childLoggers.get(name).setOptions(options);
    } else {
      const childLogger = new _Logger(this, name, options ?? {});
      this.childLoggers.set(name, childLogger);
    }
    return this.childLoggers.get(name);
  }
  setOptions(options = {}) {
    if (this.#parent) {
      this.level = parseLogLevel(options.level ?? this.#parent?.level ?? LogLevel.INFO);
      this.formatter = options.formatter ?? this.#parent?.formatter ?? new DefaultFormatter(options.colors);
      this.transports = options.transports ?? [...this.#parent?.transports ?? []];
    } else {
      this.level = parseLogLevel(options.level ?? LogLevel.INFO);
      this.formatter = options.formatter ?? new DefaultFormatter(options.colors);
      this.transports = options.transports ?? [new ConsoleTransport()];
    }
  }
  /**
   * 移除子 Logger
   */
  removeLogger(namespace) {
    return this.childLoggers.delete(namespace);
  }
  /**
   * 获取所有子 Logger 名称
   */
  getLoggerNames() {
    return Array.from(this.childLoggers.keys());
  }
  get parent() {
    return this.#parent;
  }
  /**
   * 检查是否为根 Logger
   */
  isRoot() {
    return !this.#parent;
  }
  /**
   * 记录日志的通用方法
   */
  log(level, ...args) {
    if (!this.isLevelEnabled(level)) {
      return;
    }
    let error2;
    if (level === LogLevel.ERROR) {
      const errorIndex = args.findIndex((arg) => arg instanceof Error);
      if (errorIndex !== -1) {
        error2 = args[errorIndex];
        args = args.filter((_, index) => index !== errorIndex);
      }
    }
    const formattedMessage = format(...args);
    const entry = {
      level,
      name: this.name,
      message: formattedMessage,
      timestamp: /* @__PURE__ */ new Date(),
      args,
      error: error2
    };
    const formatted = this.formatter.format(entry);
    for (const transport of this.transports) {
      try {
        transport.write(formatted);
      } catch (err) {
        console.error("Logger transport error:", err);
      }
    }
  }
  /**
   * DEBUG 级别日志
   */
  debug(...args) {
    this.log(LogLevel.DEBUG, ...args);
  }
  /**
   * INFO 级别日志
   */
  info(...args) {
    this.log(LogLevel.INFO, ...args);
  }
  /**
   * SUCCESS 日志（INFO 级别，带绿色 ✓ 标记）
   */
  success(...args) {
    this.log(LogLevel.INFO, source_default.green("\u2713 "), ...args);
  }
  /**
   * 表格日志（对齐 console.table 的纯文本输出）
   */
  table(title, columns, rows, level = "info", options) {
    const tableTitle = options?.title ?? (title || void 0);
    const body = formatLogTable(columns, rows, { style: "box", ...options, title: tableTitle });
    const message = tableTitle ? body : title ? `${title}
${body}` : body;
    if (level === "debug")
      this.debug(message);
    else
      this.info(message);
  }
  /**
   * 分节面板（多行 key-value / 结构化摘要）
   */
  panel(title, lines, level = "info") {
    const message = formatLogPanel(title, lines);
    if (level === "debug")
      this.debug(message);
    else
      this.info(message);
  }
  /**
   * WARN 级别日志
   */
  warn(...args) {
    this.log(LogLevel.WARN, ...args);
  }
  /**
   * ERROR 级别日志
   * 支持传入Error对象，会自动打印错误堆栈信息
   * @param args 错误消息及附加参数；首项为 Error 时会保留其堆栈
   */
  error(...args) {
    this.log(LogLevel.ERROR, ...args);
  }
  /**
   * 开始性能计时
   */
  time(label) {
    this.cleanupTimers();
    const startTime = performance.now();
    this.timers.set(label, startTime);
    return {
      end: () => {
        const endTime = performance.now();
        const duration = endTime - startTime;
        this.timers.delete(label);
        this.info(`${label} took ${duration.toFixed(2)}ms`);
      }
    };
  }
  /**
   * 清理过期的Timer
   */
  cleanupTimers() {
    if (this.timers.size >= this.maxTimers) {
      const now = performance.now();
      const fiveMinutes = 5 * 60 * 1e3;
      let cleaned = 0;
      for (const [label, startTime] of this.timers.entries()) {
        if (now - startTime > fiveMinutes) {
          this.timers.delete(label);
          cleaned++;
        }
      }
      if (this.timers.size >= this.maxTimers) {
        const entries = Array.from(this.timers.entries());
        const toRemove = Math.floor(this.maxTimers * 0.2);
        for (let i = 0; i < toRemove && i < entries.length; i++) {
          const [label] = entries[i];
          this.timers.delete(label);
          cleaned++;
        }
      }
      if (cleaned > 0) {
        console.warn(`[Logger] \u6E05\u7406\u4E86${cleaned}\u4E2A\u8FC7\u671FTimer\uFF0C\u5F53\u524D\u6570\u91CF: ${this.timers.size}`);
      }
    }
  }
  /**
   * 结束性能计时
   */
  timeEnd(label) {
    const startTime = this.timers.get(label);
    if (startTime) {
      const duration = performance.now() - startTime;
      this.timers.delete(label);
      this.info(`${label} took ${duration.toFixed(2)}ms`);
    } else {
      this.warn(`Timer '${label}' does not exist`);
    }
  }
  /**
   * 条件日志
   */
  logIf(condition, level, message, ...args) {
    if (condition) {
      this.log(level, message, ...args);
    }
  }
  /**
   * 获取 logger 名称
   */
  getName() {
    return this.name;
  }
};
var defaultLogger = new Logger(null, "");
function getLogger(name, options = {}, parent = defaultLogger) {
  return parent.getLogger(name, options);
}
function getAdapterLogger(adapter, endpoint, options = {}) {
  const id = String(endpoint ?? "").trim();
  if (!id)
    return getLogger(adapter, options);
  return getLogger(`${adapter}:${id}`, options);
}
function setLogger(name, options, parent = defaultLogger) {
  return parent.setLogger(name, options);
}
function setOptions(options = {}, logger = defaultLogger) {
  return logger.setOptions(options);
}
function addTransport(transport, logger = defaultLogger) {
  return logger.addTransport(transport, true);
}
function removeTransport(transport, logger = defaultLogger) {
  return logger.removeTransport(transport, true);
}
function setFormatter(formatter, logger = defaultLogger) {
  return logger.setFormatter(formatter);
}
function setLevel(level, logger = defaultLogger, recursive = false) {
  return logger.setLevel(level, recursive);
}
function getLevel(logger = defaultLogger) {
  return logger.getLevel();
}
function isLevelEnabled(level, logger = defaultLogger) {
  return logger.isLevelEnabled(level);
}
function setName(name, logger = defaultLogger) {
  return logger.name = name;
}
function getName(logger = defaultLogger) {
  return logger.name;
}
function getLoggerNames(logger = defaultLogger) {
  return logger.getLoggerNames();
}
var logger_default = defaultLogger;

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/display-path.js
import * as os2 from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
var FILE_URL_RE = /file:\/\/[^\s"'`,)\]}?#]+/g;
var UNIX_ABS_IN_TEXT_RE = /(^|[\s('"[{,])(\/(?:[\w.@$+-]|%[0-9A-Fa-f]{2})+(?:\/(?:[\w.@$+-]|%[0-9A-Fa-f]{2})+)*)/g;
var WIN_ABS_IN_TEXT_RE = new RegExp(`(^|[\\s('"\\[{,])([A-Za-z]:[\\\\/][^\\s"'\`,)\\]}]+)`, "g");
function resolveProjectRoot(options) {
  const env2 = process.env.ZHIN_PROJECT_ROOT?.trim();
  return path.resolve(options?.projectRoot ?? env2 ?? process.cwd());
}
function resolveHomeDir(options) {
  return path.resolve(options?.homeDir ?? os2.homedir());
}
function toDisplaySlashes(p) {
  return p.replace(/\\/g, "/");
}
function stripFileUrlQuery(fileUrl) {
  const q = fileUrl.indexOf("?");
  return q >= 0 ? fileUrl.slice(0, q) : fileUrl;
}
function relativizeToRoot(resolved, root) {
  if (resolved === root)
    return ".";
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!resolved.startsWith(prefix))
    return null;
  const rel = toDisplaySlashes(path.relative(root, resolved));
  return rel === "" ? "." : `./${rel}`;
}
function relativizeToHome(resolved, home) {
  if (resolved === home)
    return "~";
  const prefix = home.endsWith(path.sep) ? home : home + path.sep;
  if (!resolved.startsWith(prefix))
    return null;
  const rel = toDisplaySlashes(path.relative(home, resolved));
  return rel === "" ? "~" : `~/${rel}`;
}
function isPathLikeField(key) {
  return /path|file|dir|root|config/i.test(key);
}
function looksLikeAbsolutePath(value) {
  const v = value.trim();
  if (!v || /^https?:\/\//i.test(v))
    return false;
  if (v.startsWith("file://"))
    return true;
  if (path.isAbsolute(v))
    return true;
  if (v.startsWith("/"))
    return true;
  if (/^[A-Za-z]:[\\/]/.test(v))
    return true;
  return false;
}
function formatDisplayPath(input, options) {
  if (!input)
    return input;
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed))
    return input;
  const isFileUrl = trimmed.startsWith("file://");
  let raw = trimmed;
  if (isFileUrl) {
    try {
      raw = fileURLToPath(stripFileUrlQuery(trimmed));
    } catch {
      return input;
    }
  }
  let resolved;
  try {
    resolved = path.resolve(raw);
  } catch {
    return input;
  }
  const projectRoot = resolveProjectRoot(options);
  const homeDir = resolveHomeDir(options);
  const order = options?.preferHome ? ["home", "project"] : ["project", "home"];
  for (const kind of order) {
    const shortened = kind === "home" ? relativizeToHome(resolved, homeDir) : relativizeToRoot(resolved, projectRoot);
    if (shortened != null) {
      return isFileUrl ? `file://${shortened}` : shortened;
    }
  }
  if (isFileUrl) {
    return `file://${toDisplaySlashes(resolved)}`;
  }
  return input;
}
function applyRootShortening(text, root, style) {
  if (!root || root === "/")
    return text;
  const forward = toDisplaySlashes(root);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const forwardPrefix = `${forward}/`;
  const marker = style === "dot" ? "./" : "~/";
  let out = text;
  for (const p of [prefix, forwardPrefix].sort((a, b) => b.length - a.length)) {
    if (p.length <= 1)
      continue;
    out = out.split(p).join(marker);
  }
  const exactRep = style === "dot" ? "." : "~";
  for (const exact of [root, forward]) {
    if (exact.length <= 1)
      continue;
    const esc = exact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`${esc}(?=["'\\s)\\]},.:;!?]|$)`, "g"), exactRep);
  }
  return out;
}
function shortenPathsInText(text, options) {
  if (!text)
    return text;
  let out = text.replace(FILE_URL_RE, (m) => formatDisplayPath(m, options));
  const projectRoot = resolveProjectRoot(options);
  const homeDir = resolveHomeDir(options);
  out = applyRootShortening(out, projectRoot, "dot");
  out = applyRootShortening(out, homeDir, "tilde");
  out = out.replace(UNIX_ABS_IN_TEXT_RE, (match, lead, absPath) => {
    const shortened = formatDisplayPath(absPath, options);
    return shortened === absPath ? match : `${lead}${shortened}`;
  });
  out = out.replace(WIN_ABS_IN_TEXT_RE, (match, lead, absPath) => {
    const shortened = formatDisplayPath(absPath, options);
    return shortened === absPath ? match : `${lead}${shortened}`;
  });
  return out;
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/compact-log.js
function truncatePreview(text, max) {
  const normalized = text.trim();
  if (max === void 0 || normalized.length <= max)
    return normalized;
  return `${normalized.slice(0, max)}...`;
}
function formatCompactValue(key, value, pathOptions) {
  if (typeof value !== "string")
    return String(value);
  if (/^https?:\/\//i.test(value.trim()))
    return value;
  if (isPathLikeField(key) || looksLikeAbsolutePath(value)) {
    return formatDisplayPath(value, pathOptions);
  }
  return value;
}
function formatCompact(fields, pathOptions) {
  const parts = [];
  const op = fields.op;
  if (op !== void 0 && op !== null && op !== "") {
    parts.push(String(op));
  }
  for (const [key, value] of Object.entries(fields)) {
    if (key === "op")
      continue;
    if (value === void 0 || value === null || value === "")
      continue;
    if (value === true) {
      parts.push(key);
      continue;
    }
    parts.push(`${key}: ${formatCompactValue(key, value, pathOptions)}`);
  }
  return parts.join(" | ");
}
function formatCompactLog(tag, fields, pathOptions) {
  const body = formatCompact(fields, pathOptions);
  return body ? `[${tag}] ${body}` : `[${tag}]`;
}
function formatCompactUsage(usage, subagentUsage) {
  if (!usage.total_tokens && !usage.prompt_tokens && !usage.completion_tokens) {
    return "n/a";
  }
  const subTotal = subagentUsage?.total_tokens ?? 0;
  const base = `${usage.total_tokens} (In ${usage.prompt_tokens} / Out ${usage.completion_tokens})`;
  if (subTotal > 0) {
    const mainTotal = Math.max(0, usage.total_tokens - subTotal);
    return `${base}; main ${mainTotal} + sub ${subTotal}`;
  }
  return base;
}
function addCompactUsage(target, source) {
  if (!source)
    return;
  target.prompt_tokens += source.prompt_tokens;
  target.completion_tokens += source.completion_tokens;
  target.total_tokens += source.total_tokens;
}
var EMPTY_COMPACT_USAGE = {
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0
};

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/warn-once.js
var warnedKeys = /* @__PURE__ */ new Set();
function createWarnOnce(key) {
  return (warn2, message) => {
    if (warnedKeys.has(key))
      return;
    warnedKeys.add(key);
    warn2?.(message);
  };
}
function resetWarnOnceForTests(key) {
  if (key) {
    warnedKeys.delete(key);
    return;
  }
  warnedKeys.clear();
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/content-chain-stages.js
var CONTENT_CHAIN_STAGE = {
  STT: "stt",
  RICH_SEGMENT: "rich_segment",
  MULTIMODAL: "multimodal",
  OUTBOUND: "outbound",
  EXTRACT_MEDIA: "extract_media"
};
function formatContentChainLog(fields) {
  return formatCompactLog("Content Chain", fields);
}

// ../../media-parser-douyin-v05-20261129/source/media-parser/vendor/douyin/node_modules/@zhin.js/logger/lib/index.js
var debug = (message, ...args) => logger_default.debug(message, ...args);
var info = (message, ...args) => logger_default.info(message, ...args);
var success = (message, ...args) => logger_default.success(message, ...args);
var warn = (message, ...args) => logger_default.warn(message, ...args);
var error = (message, ...args) => logger_default.error(message, ...args);
var time = (label) => logger_default.time(label);
var timeEnd = (label) => logger_default.timeEnd(label);
var index_default = logger_default;
export {
  CONTENT_CHAIN_STAGE,
  ConsoleTransport,
  DefaultFormatter,
  EMPTY_COMPACT_USAGE,
  FileTransport,
  LOG_LEVEL_COLORS,
  LOG_LEVEL_NAMES,
  LogLevel,
  Logger,
  StreamTransport,
  addCompactUsage,
  addTransport,
  buildLogTableTotalsRow,
  createWarnOnce,
  debug,
  index_default as default,
  displayLogCategory,
  displayWidth,
  error,
  formatChipList,
  formatChipListLines,
  formatChipListLinesRaw,
  formatCompact,
  formatCompactLog,
  formatCompactUsage,
  formatContentChainLog,
  formatDisplayPath,
  formatLogKvTable,
  formatLogPanel,
  formatLogSection,
  formatLogTable,
  getAdapterLogger,
  getLevel,
  getLogger,
  getLoggerNames,
  getName,
  info,
  isLevelEnabled,
  isLogLevel,
  isLogLevelEnabled,
  isPathLikeField,
  isValidLogLevelInput,
  logLevelFromLog4js,
  looksLikeAbsolutePath,
  padDisplayEnd,
  padDisplayStart,
  parseLogLevel,
  removeTransport,
  resetWarnOnceForTests,
  setFormatter,
  setLevel,
  setLogger,
  setName,
  setOptions,
  shortenPathsInText,
  success,
  time,
  timeEnd,
  toLog4jsLevel,
  toLogLevelName,
  truncateDisplayEnd,
  truncatePreview,
  warn,
  wrapCommaSeparated,
  wrapDisplayText
};
