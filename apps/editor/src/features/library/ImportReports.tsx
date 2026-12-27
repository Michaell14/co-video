import type { ID } from '@tandem/core';
import { TriangleAlert, X } from 'lucide-react';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { IconButton } from '../../ui/core';
import { handFocus, useKeepClear } from '../../ui/layers';
import { importReports, type ImportReport, type ReportGroup } from './importReport';
import './importReport.css';

/**
 * The messages about imports in which not all went well (see `reportOf`), one card for each import,
 * in a corner of the window. They are up until they are closed, and work goes on beside them. Without
 * a `project` on the screen there are those about one that was left while its files were still read.
 */
export function ImportReports({ project }: { project: ID | null }) {
  const all = useSyncExternalStore(importReports.subscribe, importReports.get);
  const reports = project === null ? all.filter((report) => report.left) : all;
  // Before anything is painted: the messages about another project are not to be seen in this one.
  useLayoutEffect(() => {
    if (project !== null) importReports.open(project);
  }, [project]);
  // Where there are more than there is room for, the newest is the one that is seen.
  const box = useRef<HTMLDivElement>(null);
  const newest = reports.at(-1)?.id;
  useLayoutEffect(() => {
    if (newest !== undefined) box.current!.scrollTop = box.current!.scrollHeight;
  }, [newest]);
  return (
    // It is there from the start and empty, so that what comes into it is read out.
    <div className="reports" role="status" ref={box}>
      {reports.map((report) => (
        <Report key={report.id} report={report} />
      ))}
    </div>
  );
}

const SCROLLS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function Report({ report }: { report: ImportReport }) {
  const { id, title, partly, refused, flawed } = report;
  const card = useRef<HTMLElement>(null);
  useKeepClear(card);
  /** Close it, and leave the keyboard on the next one, or where files are added or a project begun. */
  const close = (from: Element) => {
    const find = (what: string) => document.querySelector<HTMLElement>(what);
    handFocus(
      from,
      () => find('.report__close') ?? find('[aria-label="Import media"], .empty .btn') ?? find('.starter'),
    );
    importReports.close(id);
  };
  return (
    <section
      ref={card}
      className="report"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close(e.target as Element);
      }}
    >
      <header className="report__head">
        <TriangleAlert />
        <h2>{title}</h2>
        <IconButton small className="report__close" label="Close" onClick={(e) => close(e.currentTarget)}>
          <X />
        </IconButton>
      </header>
      {/* Two hundred names are more than the card has room for: the keyboard can scroll them too, with
          keys that move the playhead everywhere else. */}
      <div
        className="report__body"
        tabIndex={0}
        role="group"
        aria-label="Files"
        onKeyDown={(e) => {
          if (SCROLLS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
        }}
      >
        {refused.length > 0 && <Groups title={partly ? 'Not imported' : null} groups={refused} />}
        {flawed.length > 0 && (
          <Groups title={refused.length > 0 ? 'Imported, with a problem' : null} groups={flawed} />
        )}
      </div>
    </section>
  );
}

function Groups({ title, groups }: { title: string | null; groups: ReportGroup[] }) {
  return (
    <>
      {title && <h3>{title}</h3>}
      {groups.map(({ names, what, advice }) => (
        <div key={what} className="report__group">
          <p className="report__names">
            {names.map((name, i) => (
              <span key={i} dir="auto">
                {name}
                {i < names.length - 1 && ', '}
              </span>
            ))}
          </p>
          <p>{what}</p>
          {advice && <p className="report__advice">{advice}</p>}
        </div>
      ))}
    </>
  );
}
