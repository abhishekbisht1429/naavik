/** An experiment's session files, listed on its host: each previewed
 * (pictures, text, a tensor's shape) and downloadable. */

import { Button, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { useDomain, useDomainBytes } from "../../api/hooks";
import type { Model } from "../../api/models";
import { canvasDrawn } from "../../ui/canvas";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { size } from "../../ui/format";
import { Loading } from "../../ui/Loading";
import { TextBlock } from "../../ui/TextBlock";
import { readNpy } from "./npy";

type SessionFile = Model<"SessionDirectoryFileView">;

/** How a file is previewed, by its extension. (An SVG is shown as its
 * text: drawn, it could run script.) */
export function previewOf(path: string): "picture" | "text" | "tensor" | null {
  const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(extension)) return "picture";
  if (["txt", "log", "out", "md", "yaml", "yml", "csv", "json", "svg"].includes(extension)) return "text";
  if (extension === "npy") return "tensor";
  return null;
}

/** The most text a preview shows. */
const SHOWN_TEXT = 200_000;

export function FilesTab({ mission, experiment }: { mission: string; experiment: string }) {
  const listed = useDomain("/api/v1/missions/{mission}/experiments/{experiment}/files", { params: { path: { mission, experiment } } });
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Loading query={listed}>
      {(data) => {
        const column = columnsOf<SessionFile>();
        const columns = [
          column.accessor("path", {
            header: "File",
            cell: (cell) => (
              <UnstyledButton ff="monospace" fz="sm" fw={cell.getValue() === chosen ? 700 : undefined}
                onClick={() => setChosen(cell.getValue())} aria-pressed={cell.getValue() === chosen}>
                {cell.getValue()}
              </UnstyledButton>
            ),
          }),
          column.accessor("size", { header: "Size", cell: (cell) => size(cell.getValue()) }),
          column.accessor("modified", { header: "Changed", cell: (cell) => new Date(cell.getValue() * 1000).toLocaleString() }),
        ];
        const file = data.files.find((item) => item.path === chosen);
        return (
          <Stack>
            <Text size="xs" c="dimmed" ff="monospace">{data.session_dir}</Text>
            <DataTable rows={data.files} columns={columns} rowKey={(item) => item.path} label="Session files" empty="no files yet" />
            {file && <FilePreview key={file.path} mission={mission} experiment={experiment} file={file} />}
          </Stack>
        );
      }}
    </Loading>
  );
}

function FilePreview({ mission, experiment, file }: { mission: string; experiment: string; file: SessionFile }) {
  const kind = previewOf(file.path);
  const [wanted, setWanted] = useState(kind !== null);
  const bytes = useDomainBytes("/api/v1/missions/{mission}/experiments/{experiment}/file", {
    params: { path: { mission, experiment }, query: { path: file.path } },
  }, { enabled: wanted, staleTime: Infinity });
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    if (!downloading || !bytes.data) return;
    const url = URL.createObjectURL(new Blob([bytes.data]));
    const link = document.createElement("a");
    link.href = url;
    link.download = file.path.slice(file.path.lastIndexOf("/") + 1);
    link.click();
    URL.revokeObjectURL(url);
    setDownloading(false);
  }, [downloading, bytes.data, file.path]);
  return (
    <Stack gap="xs" component="section" aria-label={`Preview of ${file.path}`}>
      <Group gap="sm">
        <Text size="sm" fw={500} ff="monospace">{file.path}</Text>
        <Button size="compact-xs" variant="light" loading={downloading && bytes.isFetching}
          onClick={() => { setWanted(true); setDownloading(true); }}>
          Download
        </Button>
      </Group>
      {bytes.error ? <Text size="sm" c="red">{bytes.error.message}</Text>
        : kind === null ? <Text size="sm" c="dimmed">no preview of this kind of file</Text>
          : !bytes.data ? <Text size="sm" c="dimmed">reading…</Text>
            : kind === "picture" ? <Picture bytes={bytes.data} label={file.path} />
              : kind === "tensor" ? <TensorSummary bytes={bytes.data} />
                : <TextPreview bytes={bytes.data} />}
    </Stack>
  );
}

function TextPreview({ bytes }: { bytes: ArrayBuffer }) {
  const text = useMemo(() => new TextDecoder().decode(bytes.slice(0, SHOWN_TEXT)), [bytes]);
  return (
    <Stack gap={4}>
      <TextBlock value={text} maxHeight={600} />
      {bytes.byteLength > SHOWN_TEXT && <Text size="xs" c="dimmed">the first {size(SHOWN_TEXT)} of {size(bytes.byteLength)}</Text>}
    </Stack>
  );
}

function TensorSummary({ bytes }: { bytes: ArrayBuffer }) {
  const summary = useMemo(() => {
    try {
      const array = readNpy(bytes);
      return `${array.dtype} [${array.shape.join(" × ")}]: draw it in the Data tab`;
    } catch (error) {
      return (error as Error).message;
    }
  }, [bytes]);
  return <Text size="sm">{summary}</Text>;
}

/** A picture decoded in the page and drawn on a canvas (the page's policy
 * loads no image from elsewhere, a `blob:` address included). */
function Picture({ bytes, label }: { bytes: ArrayBuffer; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [drawn] = useState(canvasDrawn);
  useEffect(() => {
    if (!drawn) return;
    let cancelled = false;
    createImageBitmap(new Blob([bytes])).then((bitmap) => {
      const element = canvas.current;
      if (cancelled || !element) return;
      element.width = bitmap.width;
      element.height = bitmap.height;
      element.getContext("2d")?.drawImage(bitmap, 0, 0);
    }, (error: Error) => setProblem(`it cannot be decoded: ${error.message}`));
    return () => { cancelled = true; };
  }, [bytes, drawn]);
  if (problem) return <Text size="sm" c="red">{problem}</Text>;
  if (!drawn) return <Text size="sm" c="dimmed" role="img" aria-label={label}>this browser cannot draw pictures</Text>;
  return <canvas ref={canvas} role="img" aria-label={label} style={{ maxWidth: "100%" }} />;
}
