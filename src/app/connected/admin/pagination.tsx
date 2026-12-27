"use client";

import { useState } from "react";
import { useLoad } from "../shared";

export const PAYOUT_LIMIT = 30;

export function usePage(limit = 50) {
  const [offset, move] = useState(0);
  return { limit, offset, move };
}

export function useAdminList<T>(
  key: string,
  fetchPage: (query: { limit: number; offset: number }) => Promise<T>,
  limit = 50,
) {
  const page = usePage(limit);
  const result = useLoad(key + ":" + page.offset, () =>
    fetchPage({ limit, offset: page.offset }),
  );
  return { ...result, page };
}

// A few queue endpoints return the whole list without a paging contract.
export function useLocalPage<T>(rows: T[] | undefined, limit = 50) {
  const page = usePage(limit);
  const total = rows?.length;
  const offset = total === undefined ? page.offset :
    Math.max(0, Math.min(page.offset, (Math.ceil(total / limit) - 1) * limit));
  if (offset !== page.offset) page.move(offset);
  return { page: { ...page, offset }, total, rows: rows?.slice(offset, offset + limit) };
}

type Props = {
  label: string;
  page: ReturnType<typeof usePage>;
  count?: number;
  total?: number;
  disabled?: boolean;
  onMove?: () => void;
};

export function Pager({ label, page: { offset, limit, move }, count, total, disabled, onMove }: Props) {
  const next = total === undefined ? count === limit : offset + limit < total;
  if (!offset && !next) return null;
  function change(to: number) {
    onMove?.();
    move(to);
  }
  return (
    <nav className="adm-pager" aria-label={label}>
      <button type="button" className="quiet" disabled={disabled || !offset}
        onClick={() => change(Math.max(0, offset - limit))}>Previous</button>
      <span role="status">
        Page {1 + offset / limit}
        <small>{count === undefined ? "Waiting for results" : !count ? "No more records" :
          `${offset + 1}–${offset + count}${total === undefined ? "" : " of " + total}`}</small>
      </span>
      <button type="button" className="quiet" disabled={disabled || !next || offset + limit > 100000}
        onClick={() => change(offset + limit)}>Next</button>
    </nav>
  );
}
