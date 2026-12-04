import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { type Mission, jobsOf } from "./draft";
import { ResourceFields } from "./MissionParts";

afterEach(cleanup);

function show(perExperiment: Record<string, unknown>, slurm: boolean | null) {
  let current: Mission = {};
  function Form() {
    const [mission, setMission] = useState<Mission>({ jobs: { run: { per_experiment: perExperiment, recipes: [] } } });
    current = mission;
    return <ResourceFields name="run" job={jobsOf(mission)[0]![1]} slurm={slurm} change={setMission} />;
  }
  render(<MantineProvider><Form /></MantineProvider>);
  return () => jobsOf(current)[0]![1].per_experiment;
}

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("what a Slurm host requires is asked for, before what is optional, until it is given", () => {
  const given = show({}, true);
  expect(screen.getAllByText("required on a Slurm host")).toHaveLength(3);          // time limit, CPUs, memory
  const groups = screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));
  expect(groups.indexOf("Each experiment of run gets")).toBeLessThan(groups.indexOf("Limits of run"));
  const before = (a: string | RegExp, b: RegExp) =>
    screen.getByLabelText(a).compareDocumentPosition(screen.getByLabelText(b)) & Node.DOCUMENT_POSITION_FOLLOWING;
  for (const needed of ["Time limit: hours", /^CPU cores/, "Memory: amount"]) expect(before(needed, /^GPUs/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Time limit: 1 day" }));
  type(/^GPUs/, "1");
  type(/^CPU cores/, "8");
  type("Memory: amount", "32");
  expect(given()).toEqual({ walltime: "1-00:00:00", gpus: 1, cpus: 8, memory: "32G" });
  expect(screen.queryByText("required on a Slurm host")).toBeNull();
});

test("a host that does not require them says they are optional", () => {
  show({}, false);
  expect(screen.queryByText("required on a Slurm host")).toBeNull();
  expect(screen.getAllByText(/Optional on this host/)).toHaveLength(3);
});

test("while the host is not known, it is said which hosts require them", () => {
  show({}, null);
  expect(screen.queryByText("required on a Slurm host")).toBeNull();
  expect(screen.getAllByText(/Required on Slurm hosts/)).toHaveLength(3);
});

test("a time limit is typed in parts, and taken away", () => {
  const given = show({ walltime: "01:30:00" }, null);
  const part = (name: string) => (screen.getByLabelText(`Time limit: ${name}`) as HTMLInputElement).value;
  expect([part("days"), part("hours"), part("minutes")]).toEqual(["", "1 hours", "30 min"]);
  type("Time limit: days", "2");
  expect(given()).toEqual({ walltime: "2-01:30:00" });
  type("Time limit: minutes", "");
  expect(given()).toEqual({ walltime: "2-01:00:00" });
  // More hours than a day stay as typed, and are written as days.
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(given()).toEqual({});
  type("Time limit: hours", "36");
  expect(part("hours")).toBe("36 hours");
  expect(given()).toEqual({ walltime: "1-12:00:00" });
});

test("seconds of a time limit are kept", () => {
  const given = show({ walltime: "00:10:30" }, null);
  type("Time limit: hours", "1");
  expect(given()).toEqual({ walltime: "01:10:30" });
});

test("a value written some other way is shown and changed as its text", () => {
  const given = show({ walltime: "an hour", memory: "64", cpus: "many", other: 1 }, true);
  expect(screen.getByText("not a time limit: [days-]HH:MM:SS")).toBeTruthy();
  type(/^Time limit/, "02:00:00");
  type(/^Memory/, "64G");
  type(/^CPU cores/, "");
  type(/^other/, "");
  expect(given()).toEqual({ walltime: "02:00:00", memory: "64G" });
  expect((within(screen.getByRole("group", { name: "Memory" })).getByLabelText("Memory: amount") as HTMLInputElement).value).toBe("64");
});
