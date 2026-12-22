// Writes the synthetic records of the screen test of the engine, and
// `records.txt`: run `node crates/vvorkflow-engine/tests/screens/records.mjs`,
// then `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`.
//
// `vim.out` and `less.out` are not synthetic: they are the output of vim 9.1
// and less in a pseudo-terminal of 80 by 24 columns, with
// `TERM=xterm-256color`, in an empty folder. This script keeps them.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
const E = "\x1b";
const C = (s) => `${E}[${s}`;
const records = [];
const add = (name, columns, rows, text) => {
  writeFileSync(`${dir}${name}.out`, Buffer.from(text, "utf8"));
  records.push(`${name} ${columns} ${rows}`);
};

// 1. A shell session: a colored prompt, commands, and listings.
{
  let s = "";
  const prompt = (cwd) =>
    `${C("1;32m")}me@box${C("0m")}:${C("1;34m")}${cwd}${C("0m")}$ `;
  s += prompt("~/app") + "ls\r\n";
  const files = [
    "Cargo.toml",
    "README.md",
    "src",
    "target",
    "tests",
    "notes.txt",
    "run.sh",
  ];
  s +=
    files
      .map((f) =>
        f === "src" || f === "target" || f === "tests"
          ? `${C("01;34m")}${f}${C("0m")}`
          : f === "run.sh"
            ? `${C("01;32m")}${f}${C("0m")}`
            : f,
      )
      .join("  ") + "\r\n";
  s += prompt("~/app") + "cat notes.txt\r\n";
  for (let i = 1; i <= 30; i++)
    s += `line ${i}: the quick brown fox jumps over the lazy dog\r\n`;
  s +=
    prompt("~/app") +
    'echo "가나다 한글 테스트 😀 done"\r\n가나다 한글 테스트 😀 done\r\n';
  s +=
    prompt("~/app") +
    "git status\r\nOn branch main\r\nChanges not staged for commit:\r\n\t" +
    C("31m") +
    "modified:   src/main.rs" +
    C("m") +
    "\r\n\r\n";
  s += prompt("~/app");
  add("shell", 80, 24, s);
}

// 2. Colors and attributes, and erased cells with a background.
{
  let s = "";
  for (let i = 0; i < 8; i++)
    s += `${C(`3${i}m`)}fg${i} ${C(`4${i}m`)}bg${i}${C("0m")} `;
  s += "\r\n";
  for (let i = 0; i < 8; i++)
    s += `${C(`9${i}m`)}br${i} ${C(`10${i}m`)}BR${i}${C("0m")} `;
  s += "\r\n";
  for (let i = 0; i < 32; i++)
    s += `${C(`38;5;${i * 8}m`)}#${C(`48;5;${255 - i}m`)}=`;
  s += C("0m") + "\r\n";
  for (let i = 0; i < 32; i++)
    s += `${C(`38;2;${i * 8};${255 - i * 8};128m`)}*${C(`48:2::${i * 4}:0:${255 - i * 4}m`)}+`;
  s += C("m") + "\r\n";
  s += `${C("1m")}bold${C("22m")} ${C("2m")}dim${C("22m")} ${C("3m")}italic${C("23m")} ${C("4m")}under${C("24m")} ${C("4:3m")}curly${C("4:0m")} ${C("21m")}double${C("24m")} ${C("5m")}blink${C("25m")} ${C("7m")}inverse${C("27m")} ${C("8m")}hidden${C("28m")} ${C("9m")}strike${C("29m")} ${C("53m")}over${C("55m")}\r\n`;
  s += `${C("4:3;58;5;196m")}red curly${C("59m")} white${C("0m")} ${C("4;58:2::0:255:0m")}green line${C("0m")}\r\n`;
  s += `${C("41m")}erase to the end${C("K")}${C("0m")}\r\n`;
  s += `${C("44m")}${C("20X")}${C("0m")}after twenty erased\r\n`;
  s += `${C("42m")}${C("2K")}${C("0m")}\r\n`;
  s += `${C("1;31;43m")}mixed${C("39m")} default fg${C("49m")} default bg${C("0m")}\r\n`;
  s += `${C("7;34m")} status line ${C("K")}${C("0m")}\r\n`;
  s += `${C("48;5;22m")}${C("J")}${C("0m")}after J`;
  add("colors", 80, 24, s);
}

// 3. Wrapping: long lines, wide characters at the end of a line, combining
// marks, and the end of a wrapped line erased.
{
  let s = "";
  s += "a".repeat(100) + "\r\n";
  s += "b".repeat(40) + "\r\n";
  s += "x".repeat(39) + "가나다라" + "\r\n";
  s += "y".repeat(38) + "가나다라" + "\r\n";
  s += "é and ä combine; ñ too\r\n";
  s +=
    "한국어 문장이 길게 이어져서 줄 끝을 넘어가는 경우를 확인합니다. 줄바꿈이 잘 되는지 봅니다.\r\n";
  s += "😀😁😂🤣😃😄😅😆😉😊😋😎😍😘🥰😗😙😚🙂🤗🤩🤔🤨😐😑😶🙄😏😣😥\r\n";
  s += "z".repeat(45) + `\r${C("41m")}` + "Z".repeat(5) + C("0m") + "\r\n";
  s += "w".repeat(50) + `${C("A")}${C("35G")}${C("K")}${C("B")}\r\n`;
  s += `${C("43m")}` + "q".repeat(55) + C("0m") + "\r\n";
  s += "tab\there\tand\there\r\n";
  s += "​zero width\r\n";
  s += "last line with no new line " + "k".repeat(30);
  add("wrap", 40, 12, s);
}

// 4. A long scrollback with wrapped lines.
{
  let s = "";
  for (let i = 0; i < 160; i++) {
    s +=
      `${C(`3${i % 8}m`)}${String(i).padStart(4, "0")}${C("m")} ` +
      "data ".repeat(i % 23) +
      "\r\n";
  }
  s += "end";
  add("scrollback", 60, 20, s);
}

// 5. The alternate screen, as an editor uses it.
{
  let s = "before the editor\r\nsecond line\r\n";
  s += `${C("?1049h")}${C("22;0;0t")}${C("1;24r")}${C("?12h")}${C("?12l")}${C("H")}${C("2J")}`;
  for (let i = 1; i <= 22; i++)
    s += `${C(`${i};1H`)}${C("34m")}${String(i).padStart(3)} ${C("m")}fn line_${i}() {}`;
  s += `${C("23;1H")}${C("7m")} main.rs [+] ${C("K")}${C("m")}${C("24;1H")}-- INSERT --`;
  s += `${C("2;21r")}${C("21;1H")}\n${C("21;1H")}${C("34m")} 23 ${C("m")}fn added() {}`;
  s += `${C("2;1H")}${E}M${C("2;1H")}${C("34m")}  0 ${C("m")}// top`;
  s += `${C("1;24r")}${C("5;1H")}${C("2L")}inserted${C("8;1H")}${C("1M")}`;
  s += `${C("10;5H")}${C("3P")}${C("11;5H")}${C("4@")}${C("12;5H")}${C("6X")}`;
  s += `${C("?25l")}${C("15;10H")}${C("?25h")}`;
  add("alternate", 80, 24, s);
  add(
    "alternate-exit",
    80,
    24,
    s + `${C("?1049l")}${C("23;0;0t")}after the editor\r\n`,
  );
}

// 6. The modes.
{
  let s = "modes\r\n";
  s += `${C("?2004h")}${C("?1002h")}${C("?1006h")}${C("?1004h")}${C("?1h")}${E}=${C("5 q")}`;
  s += `${C("5;15r")}${C("?6h")}${C("3;4H")}in region${C("?6l")}`;
  s += `${C("4h")}${C("1;1H")}INS${C("4l")}${C("?7l")}${C("2;75H")}no wrap here: abcdefghijkl${C("?7h")}`;
  s += `${C("?45h")}${C("?2026h")}${C("?2031h")}${C("20;1H")}${C("?1000h")}${C("?1016h")}`;
  s += `${C("6 q")}${C("?25l")}${C("20h")}line feed\ncarriage${C("20l")}`;
  add("modes", 80, 24, s);
}

// 7. Titles, and sequences that the engine ignores.
{
  let s = `${E}]0;first title${E}\\one\r\n${E}]2;second title\x07two\r\n${E}]1;icon only\x07three\r\n`;
  s += `${E}]8;;https://example.com/${E}\\link${E}]8;;${E}\\ text\r\n`;
  s += `${E}]4;1;rgb:ff/00/00\x07${E}]11;?\x07${E}P$qm${E}\\${E}_apc string${E}\\${E}^pm${E}\\`;
  s += `${C(">4;2m")}${C("?u")}${C(">1u")}${C("=5u")}${C("c")}${C(">c")}${C("6n")}${C("?6n")}${C("5n")}${C("?2004$p")}`;
  s += `${E}]2;한글 제목 😀\x07after\r\n${E}]2;\x07`;
  add("titles", 80, 24, s);
}

// 8. Progress bars, cursor saves, and redraws.
{
  let s = "Compiling...\r\n";
  for (let i = 0; i <= 20; i++)
    s += `\r${C("32m")}[${"=".repeat(i)}${" ".repeat(20 - i)}]${C("m")} ${i * 5}%${C("K")}`;
  s += "\r\n";
  s += `${C("1;33m")}${E}7${C("m")}${C("10;10H")}moved${E}8after restore\r\n`;
  s += `${C("s")}${C("5;5H")}${C("4m")}saved by s${C("u")}${C("24m")}back\r\n`;
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < 4; i++) s += `task ${i}: step ${k}${C("K")}\r\n`;
    if (k < 2) s += C("4A");
  }
  s += `${C("31m")}error${C("m")}: done`;
  add("progress", 50, 16, s);
}

// 9. Charsets.
{
  let s = `${E}(0lqqqqk\r\nx    x\r\nmqqqqj${E}(B\r\n`;
  s += `${E})0\x0eabc\x0fabc\r\n${E}(A#${E}(B#\r\n`;
  s += `${E}(0${E}7${E}(Bsaved${E}(0${E}8qq${E}(B\r\n`;
  add("charsets", 40, 10, s);
}

// 10. Edits: insert, delete, repeat, scroll, tabs, and resets.
{
  let s = "";
  for (let i = 1; i <= 10; i++)
    s += `row ${i} ` + "abcdefghij".repeat(3) + "\r\n";
  s += `${C("2;5H")}${C("3@")}${C("3;5H")}${C("3P")}${C("4;5H")}${C("5X")}`;
  s += `${C("5;1H")}R${C("9b")}${C("6;1H")}가${C("3b")}`;
  s += `${C("3;8r")}${C("2S")}${C("1T")}${C("r")}`;
  s += `${C("7;1H")}${C("3 @")}${C("8;1H")}${C("2 A")}`;
  s += `${C("9;10H")}${C("2'}")}${C("1'~")}`;
  s += `${C("11;1H")}${C("3g")}${E}H${C("11;20H")}${E}H${C("11;1H")}\ta\tb\tc${C("2Z")}X${C("3I")}Y`;
  s += `${C("12;1H")}${C('1"q')}protected${C('0"q')} ${C("12;1H")}${C("?K")}`;
  s += `${C("13;3H")}${C("1J")}`;
  add("edits", 50, 16, s);
  add(
    "reset",
    50,
    16,
    s +
      `${C("?1049h")}${C("1;31m")}${C("5;10r")}${C("!p")}after soft reset\r\n${E}cafter full reset\r\n${E}#8`,
  );
}

// 11. Scroll regions that start at the top, and lines that leave the scrollback.
{
  let s = "";
  for (let i = 0; i < 30; i++) s += `filler ${i}\r\n`;
  s += `${C("1;10r")}${C("10;1H")}`;
  for (let i = 0; i < 15; i++) s += `\nregion ${i}`;
  s += `${C("r")}${C("20;1H")}${C("3J")}after clear of the scrollback`;
  add("regions", 40, 20, s);
}

// 12. Changes of the size: narrower, wider, fewer rows, and more rows.
{
  const parts = [];
  let p1 = "";
  for (let i = 0; i < 50; i++) {
    const words =
      "word ".repeat(i % 13) + (i % 5 === 0 ? "한글 넓은 글자 ".repeat(2) : "");
    p1 += `${C(`3${i % 8}m`)}${String(i).padStart(2, "0")}${C("m")} ${words}\r\n`;
  }
  parts.push(p1);
  parts.push("after narrow: " + "n".repeat(70) + "\r\nshort\r\n");
  parts.push(
    "after wide: " +
      "w".repeat(90) +
      "\r\n가나다라마바사아자차카타파하 " +
      "\r\n",
  );
  parts.push("after fewer rows\r\n1\r\n2\r\n3\r\n");
  parts.push("after more rows: end");
  const sizes = ["30x10", "70x16", "70x8", "50x20"];
  let text = "";
  const changes = [];
  parts.forEach((part, i) => {
    text += part;
    if (i < sizes.length)
      changes.push(`@${Buffer.byteLength(text)}:${sizes[i]}`);
  });
  add("resize", 40, 12, text);
  records[records.length - 1] += " " + changes.join(" ");
}
{
  let text = "normal screen text that is long enough to wrap at the width\r\n";
  text += `${C("?1049h")}${C("H")}${C("2J")}`;
  for (let i = 1; i <= 10; i++) text += `${C(`${i};1H`)}alt ${i}`;
  const first = Buffer.byteLength(text);
  text += `${C("5;5H")}after resize in the alternate screen`;
  const second = Buffer.byteLength(text);
  text += `${C("?1049l")}back in the normal screen\r\n`;
  add("resize-alternate", 40, 12, text);
  records[records.length - 1] += ` @${first}:25x8 @${second}:60x14`;
}

// 13. An agent of the terminal, as Claude Code draws: a title with a spinner,
// synchronized output, the symbols and the emoji of its messages, Hangul,
// frames that a redraw erases with cursor-up and erase-line, also frames
// taller than the screen, the cursor moved to the caret of the input, and
// the keyboard modes that it asks for.
{
  const sync = (s) => `${C("?2026h")}${s}${C("?2026l")}`;
  const rule = "─".repeat(58);
  const frame = (status, input, extra = 0) => {
    const lines = [];
    for (let i = 0; i < extra; i++) lines.push(`  ⎿  출력 줄 ${i + 1} ✔️ ⚠️ 👨‍👩‍👧 ✳ ※ → …`);
    lines.push(`${C("38;2;215;119;87m")}${status}${C("39m")} (8h 6m · ↓ 270.6k tokens)`);
    lines.push(rule);
    lines.push(`❯ ${input}`);
    lines.push(rule);
    lines.push(`${C("2m")}  ⏵⏵ auto mode on · 2 shells · esc to interrupt${C("22m")}`);
    return lines;
  };
  let height = 0;
  const draw = (lines, caret) => {
    let s = "";
    if (height > 0) s += `${C("2K")}${C("1A")}`.repeat(height - 1) + `${C("2K")}${C("G")}`;
    s += lines.join("\r\n");
    height = lines.length;
    // The cursor goes to the caret of the input, for the input method.
    if (caret) s += `\r${C("3A")}${C(`${caret}C`)}`;
    return sync(s);
  };
  const back = () => `${C("3B")}\r`;
  let s = `${E}]0;◑ 개발 계획 현황\x07${C("?25l")}${C("?2004h")}${C("?1004h")}${C(">1u")}${C(">4;2m")}${C("2 q")}`;
  s += "▐▛███▜▌   Claude Code v9.9\r\n▝▜█████▛▘  Opus · ~/code/app\r\n  ▘▘ ▝▝\r\n\r\n";
  for (let turn = 1; turn <= 4; turn++) {
    s += `${C("1m")}⏺${C("22m")} 메시지 ${turn}: 터미널 상태가 이상한데 왜지? 하단 몇줄이 상단에 고정되어있고 ◐◓◑◒\r\n`;
    s += draw(frame(`✻ Beaming… ${turn}`, ""), 0);
    s += back();
    s += draw(frame(`✻ Beaming… ${turn}`, "입력 중인 글자", turn * 4), 9);
    s += back();
    s += draw(frame(`· Thinking ${turn}`, ""), 0);
    s += back();
    s += `${E}]0;${["◐", "◓", "◑", "◒"][turn - 1]} 개발 계획 현황\x07`;
    s += `${E}7${C("1;1H")}${C("2m")}saved${C("22m")}${E}8`;
    s += "\r\n";
    height = 0;
  }
  s += draw(frame("✻ Done", "입"), 3);
  add("agent", 60, 16, s);
}

// 14. REP within one line, at one line, and above it, which prints one line
// of characters in the engine and in the terminal of the web UI.
{
  let s = `a${C("5b")}\r\n`;
  s += `b${C("39b")}${C("40b")}\r\n`;
  s += `c${C("41b")}\r\n`;
  s += `가${C("30b")}\r\n`;
  s += `e\u0301${C("100b")}\r\n`;
  s += `x${C("2147483647b")}\r\n`;
  s += `${C("?7l")}y${C("1000b")}${C("?7h")}\r\n`;
  s += `${C("31m")}z${C("b")}${C("b")}${C("0m")} done`;
  add("repeat", 40, 10, s);
}

// 15. The keyboard modes of a program on Windows: the win32 input mode that
// ConPTY sets at its start and after each full reset (DECSET 9001), and the
// Kitty keyboard flags of the programs, with a stack for each screen (push,
// pop, and set). An agent pushes flags in the normal screen, a program in the
// alternate screen pushes its own, one leaves the alternate screen without a
// pop, the screens change twice in a row, a push fills the stack, and a soft
// reset and a full reset clear the flags.
{
  const line = (text) => `${text} ${".".repeat(40 - text.length)}\r\n`;
  let s = `${C("?9001h")}${C("?1004h")}` + line("shell prompt");
  s += `${C(">1u")}` + line("agent pushed 1");
  s += `${C(">5u")}${C("=3;2u")}` + line("agent pushed 5, set 3 with or");
  s += `${C("=1;3u")}` + line("agent reset 1");
  s +=
    `${C("?1049h")}${C("H")}${C("2J")}` +
    line("program in the alternate screen");
  s += `${C(">31u")}${C(">7u")}` + line("program pushed 31 and 7");
  s += `${C("=8;1u")}` + line("program set 8");
  s += `${C("?1049l")}` + line("back in the normal screen, no pop");
  s += `${C("<u")}` + line("agent popped 1");
  s += `${C("?1047h")}` + line("alternate screen again");
  s += `${C("<2u")}${C("?1047l")}` + line("normal screen again");
  s += `${C("?1049l")}${C("?1049l")}` + line("left the normal screen twice");
  s += `${C("?1047h")}${C("?1047h")}` + line("entered the alternate twice");
  s += `${C("?1047l")}${C(">2u")}` + line("normal screen, pushed 2");
  for (let i = 1; i <= 20; i++) s += C(`>${i}u`);
  s += line("twenty pushes");
  s += `${C("<3u")}${C("=0;1u")}` + line("popped 3, set 0");
  s += `${C("!p")}` + line("soft reset");
  s += `${C(">2u")}${C("?9001h")}` + line("pushed 2 after the soft reset");
  s += `${E}c${C("?9001h")}${C("?1004h")}` + line("full reset, the mode again");
  s +=
    `${C(">1u")}${C("<10u")}${C(">3u")}` +
    line("pushed 1, popped 10, pushed 3");
  s +=
    `${C("?1049h")}${C(">4u")}${C(">6u")}` +
    line("alternate screen, pushed 4 and 6");
  s += "end";
  add("keyboard", 60, 12, s);
}

records.push("vim 80 24", "less 80 24");
writeFileSync(`${dir}records.txt`, records.join("\n") + "\n");
