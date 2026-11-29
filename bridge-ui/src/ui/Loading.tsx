/** What a page shows for a query: its error, a loader, or its content. */

import { Center, Loader } from "@mantine/core";
import type { ReactNode } from "react";

import type { ApiError } from "../api/client";
import { ErrorPanel } from "./ErrorPanel";

export function Loading<Data>({
  query,
  children,
}: {
  query: { data?: Data | undefined; error: ApiError | null };
  children: (data: Data) => ReactNode;
}) {
  if (query.error) return <ErrorPanel error={query.error} />;
  if (query.data === undefined) {
    return (
      <Center p="xl">
        <Loader size="sm" />
      </Center>
    );
  }
  return <>{children(query.data)}</>;
}
