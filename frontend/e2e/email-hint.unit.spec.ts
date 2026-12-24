import { expect, test } from "@playwright/test";

import {
  emailHint,
  emailHintDelay,
  emailProblemAfterEdit,
  LEFT_FIELD_MS,
  TYPING_PAUSE_MS,
} from "../src/features/auth/lib/emailHint";

const hint = (typed: string, domain = "campus.example") => {
  const found = emailHint(typed, domain);
  return found && `${found.problem} ${found.example}`;
};

test("an unfinished address is told the part it is missing, in the school's own words", () => {
  expect(hint("goose")).toBe("at campus.example");
  expect(hint("goose@")).toBe("school campus.example");
  expect(hint("goose@camp")).toBe("school campus.example");
  expect(hint("goose@campus")).toBe("ending .example");
  expect(hint("goose@campus.")).toBe("ending .example");
  expect(hint("goose@campus.e")).toBe("ending .example");
  expect(hint("Goose@Campus")).toBe("ending .example");
  // A school whose addresses have more than one dot gets the whole rest of it.
  expect(hint("goose@mail", "mail.college.example")).toBe("ending .college.example");
  // Another host is guessed at by the school's own ending, except everyday mail.
  expect(hint("goose@college")).toBe("ending .example");
  expect(hint("goose@gmail")).toBe("ending .com");
  expect(hint("goose@libr", "library.test")).toBe("school library.test");
});

test("a malformed address is told what is wrong with it", () => {
  expect(hint("goose@@campus.example")).toBe("oneAt campus.example");
  expect(hint("goose two@campus.example")).toBe("space campus.example");
  expect(hint("@campus.example")).toBe("start campus.example");
  for (const typed of [
    "goose@campus..example",
    "goose@campus,example",
    "goose..two@campus.example",
    ".goose@campus.example",
    "goose.@campus.example",
  ]) {
    expect(hint(typed), typed).toBe("dots campus.example");
  }
});

test("an empty box and a whole address are told nothing", () => {
  for (const typed of [
    "",
    "  ",
    "goose@campus.example",
    " goose@campus.example ",
    "g.oose+events@edu.campus.example",
    "goose@example.com",
    "josé@example.org",
  ]) {
    expect(hint(typed), typed).toBeNull();
  }
});

test("the hint waits for a pause, and never for the first part until they leave the box", () => {
  expect(emailHintDelay("ending", false)).toBe(TYPING_PAUSE_MS);
  expect(emailHintDelay("at", false)).toBeNull();
  expect(emailHintDelay("at", true)).toBe(LEFT_FIELD_MS);
  expect(emailHintDelay("ending", true)).toBe(LEFT_FIELD_MS);
  expect(emailHintDelay(null, true)).toBeNull();
});

test("a shown hint stays while it is still true and goes the moment it is not", () => {
  const edit = (shown: Parameters<typeof emailProblemAfterEdit>[0], typed: string) =>
    emailProblemAfterEdit(shown, typed, "campus.example");
  expect(edit("ending", "goose@campus.")).toBe("ending");
  expect(edit("ending", "goose@campus.e")).toBe("ending");
  expect(edit("ending", "goose@campus.example")).toBeNull();
  // Another problem waits for its own pause.
  expect(edit("school", "goose@campus")).toBeNull();
  // Back in the first part, they are writing it: nothing until they leave again.
  expect(edit("at", "goose2")).toBeNull();
  expect(edit(null, "goose@campus")).toBeNull();
});
