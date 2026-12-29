import { expect, test } from "vitest";

import { runGroups } from "./groups";

const shapes = (text: string) => runGroups(text, 0).map((group) => [group.title, group.entries.map((entry) => entry.text)]);

const TRACEBACK = `Traceback (most recent call last):
  File "train.py", line 3, in <module>
    run()
    ^^^^^
RuntimeError: shapes do not match:
\tsize of a: 3
`;

test("a traceback is one folded error under the exception it ends in, the lines around it as they came", () => {
  const groups = runGroups(`start\n${TRACEBACK}after\n`, 0);
  expect(groups.map((group) => [group.title, group.entries.length, group.open, group.level, group.counts])).toEqual([
    ["", 1, true, undefined, undefined], ["RuntimeError: shapes do not match:", 6, false, "error", 1], ["", 1, true, undefined, undefined]]);
  expect(groups.flatMap((group) => group.entries.map((entry) => entry.text)).join("\n") + "\n").toBe(`start\n${TRACEBACK}after\n`);    // nothing lost
});

test("exceptions raised one from another are one failure, under the last", () => {
  const second = `Traceback (most recent call last):\n  File "b.py", line 1\nValueError: bad config\n`;
  for (const between of ["\nDuring handling of the above exception, another exception occurred:\n\n",
    "\nThe above exception was the direct cause of the following exception:\n\n"]) {
    expect(shapes(TRACEBACK + between + second + "done\n").map(([title]) => title)).toEqual(["ValueError: bad config", ""]);
  }
  expect(shapes(`${TRACEBACK}\n${second}`).map(([title]) => title)).toEqual(["RuntimeError: shapes do not match:", "", "ValueError: bad config"]);   // two failures
});

test("a rank's traceback is read behind its mark, and one the log stops in says so", () => {
  const ranked = TRACEBACK.trimEnd().split("\n").map((line) => `[rank1]: ${line}`).join("\n");
  expect(shapes(`${ranked}\n[rank0]: fine\n`)).toEqual([["RuntimeError: shapes do not match:", ranked.split("\n").map((line) => line)], ["", ["[rank0]: fine"]]]);
  expect(shapes("Traceback (most recent call last):\n  File \"a.py\", line 1\n")[0]![0]).toBe("Traceback, with no exception after it");
  expect(shapes("Traceback (most recent call last):\n  File \"a.py\"\nKeyboardInterrupt\n")[0]![0]).toBe("KeyboardInterrupt");
});

test("Python warnings following each other are one group; a warning alone is named by what it says", () => {
  const warning = (category: string, line: number) => `/site/lib.py:${line}: ${category}: do not\n  old_call()\n`;
  const [alone, , many] = runGroups(`${warning("UserWarning", 1)}step 1\n${warning("UserWarning", 2)}${warning("FutureWarning", 3)}`, 0);
  expect([alone!.title, alone!.counts, alone!.open, alone!.level]).toEqual(["UserWarning: do not", 1, false, "warning"]);
  expect([many!.title, many!.counts, many!.entries.length]).toEqual(["2 warnings: UserWarning, FutureWarning", 2, 4]);
});

test("a progress line is shown once, as last written, and colours are left out", () => {
  expect(shapes("\r 1%|\r 50%|#\r100%|##\nepoch \x1b[32mdone\x1b[0m\r\n")).toEqual([["", ["100%|##", "epoch done"]]]);
});

test("as output arrives, what was there keeps its key", () => {
  const keys = (text: string) => runGroups(text, 0).flatMap((group) => [group.key, ...group.entries.map((entry) => entry.key)]);
  const before = keys(`one\n${TRACEBACK}`);
  expect(keys(`one\n${TRACEBACK}two\nthree\n`).slice(0, before.length)).toEqual(before);
  expect(new Set(before).size).toBe(before.length - 1);                 // (a traceback and its first line share theirs)
});
