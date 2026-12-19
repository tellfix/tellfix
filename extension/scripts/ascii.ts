// Chrome refuses to inject a script file that holds a Unicode non-character
// ("isn't UTF-8 encoded"), and the widget's bundle has one: a library checks
// for U+FFFE, a byte-order mark the wrong way round. So every script is
// shipped as ASCII, each other UTF-16 unit written as its \u escape, which
// means the same in JavaScript source: in a string, a template, a regular
// expression, a comment or a name.
//
// One case needs care: a character already behind a backslash ("\é", an
// identity escape meaning just "é"). Adding a second backslash there would
// turn it into a literal backslash, so the escape reuses the one in place.
// The one source this can't keep is String.raw, which sees escapes as
// written; no bundled script uses it on non-ASCII text.

export function asciiOnly(code: string): string {
  let out = "";
  let backslashes = 0;
  for (let i = 0; i < code.length; i++) {
    const unit = code.charCodeAt(i);
    if (unit < 0x80) {
      out += code[i];
      backslashes = unit === 0x5c ? backslashes + 1 : 0;
      continue;
    }
    const escape = `u${unit.toString(16).padStart(4, "0")}`;
    out += backslashes % 2 === 1 ? escape : `\\${escape}`;
    backslashes = 0;
  }
  return out;
}
