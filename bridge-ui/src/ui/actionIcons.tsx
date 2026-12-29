import {
  IconArrowBackUp, IconArrowForwardUp, IconArrowLeft, IconArrowUp, IconBell, IconHistory, IconClockPlus, IconDeviceFloppy, IconDownload, IconFilePlus, IconFileText,
  IconChartDots, IconCopy, IconGitCompare, IconPlayerPlay, IconPlayerStop, IconPlus, IconPencil, IconRefresh, IconRestore, IconRocket,
  IconSettings, IconArrowUpRight, IconTrash, IconTopologyStar3, type IconProps,
} from "@tabler/icons-react";

export const actionIcons = {
  launch: IconRocket,
  insert: IconPlus,
  newMission: IconFilePlus,
  viewConfig: IconFileText,
  resume: IconPlayerPlay,
  extend: IconClockPlus,
  cancel: IconPlayerStop,
  fetch: IconDownload,
  "fetch-datasets": IconDownload,
  sync: IconRefresh,
  compare: IconGitCompare,
  analyse: IconChartDots,
  save: IconDeviceFloppy,
  undo: IconArrowBackUp,
  redo: IconArrowForwardUp,
  resetLayout: IconRestore,
  settings: IconSettings,
  back: IconArrowLeft,
  up: IconArrowUp,
  history: IconHistory,
  open: IconArrowUpRight,
  notify: IconBell,
  rename: IconPencil,
  duplicate: IconCopy,
  delete: IconTrash,
  graph: IconTopologyStar3,
};

/** The surrounding control supplies the action's accessible name. */
export function ActionGlyph({ action, size = 14, ...props }: IconProps & { action: keyof typeof actionIcons }) {
  const Icon = actionIcons[action];
  return <Icon size={size} {...props} aria-hidden />;
}
