import { Plus, X } from "lucide-react";
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  activeTab,
  addTab,
  closeTab,
  getTabs,
  moveTab,
  type QueryTab,
  renameTab,
  selectTab,
  subscribeToTabs,
} from "./tabs";

export type QueryTabsHandle = {
  /** Asks for a new name for the active tab. */
  rename(): void;
};

/** Whether `event` is Alt+Page Up or Alt+Page Down, which switch tabs. */
function tabStep(event: globalThis.KeyboardEvent): number {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  return event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
}

function RenameDialog({ tab, onClose }: { tab: QueryTab | null; onClose: () => void }) {
  return (
    <Dialog open={tab !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Rename tab</DialogTitle>
        <DialogDescription>A short name helps you find the query later.</DialogDescription>
        {tab && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              renameTab(tab.id, new FormData(event.currentTarget).get("name")?.toString() ?? "");
              onClose();
            }}
          >
            <input
              name="name"
              aria-label="Name"
              defaultValue={tab.name}
              className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <Button type="submit">Rename</Button>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The query tabs above the editor, as an ARIA tab list: arrow keys, Home and End move between
 * tabs, F2 renames one and Delete closes it. Alt+Page Up and Alt+Page Down switch tabs from
 * anywhere on the page.
 */
export function QueryTabs({ ref, panelId }: { ref?: Ref<QueryTabsHandle>; panelId: string }) {
  const { tabs, activeId } = useSyncExternalStore(subscribeToTabs, getTabs);
  const [renaming, setRenaming] = useState<QueryTab | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Set when the keyboard moved between tabs, so focus follows the newly selected one.
  const follow = useRef(false);

  useImperativeHandle(ref, () => ({ rename: () => setRenaming(activeTab()) }));

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const step = tabStep(event);
      // A dialog keeps the keyboard to itself; switching tabs behind it would go unseen.
      if (!step || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      follow.current = list.current?.contains(document.activeElement) ?? false;
      moveTab(step);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the newly selected tab is on screen.
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [activeId, tabs]);

  const onKeyDown = (event: KeyboardEvent, tab: QueryTab, index: number) => {
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[
      event.key
    ];
    if (target !== undefined) {
      event.preventDefault();
      follow.current = true;
      selectTab(tabs[(target + tabs.length) % tabs.length]?.id ?? "");
    } else if (event.key === "F2") {
      event.preventDefault();
      setRenaming(tab);
    } else if (event.key === "Delete" && tabs.length > 1) {
      event.preventDefault();
      follow.current = true;
      closeTab(tab.id);
    }
  };

  return (
    <div className="flex min-w-0 flex-1 items-end gap-1 self-stretch px-1">
      <div
        ref={list}
        role="tablist"
        aria-label="Query tabs"
        className="flex min-w-0 items-end overflow-x-auto"
      >
        {tabs.map((tab, index) => {
          const selected = tab.id === activeId;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`query-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={panelId}
              aria-keyshortcuts={tabs.length > 1 ? "F2 Delete" : "F2"}
              tabIndex={selected ? 0 : -1}
              title={`${tab.name}. Double-click to rename.`}
              className={`group flex h-7 max-w-48 shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/30 ${
                selected
                  ? "border-border bg-background font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => selectTab(tab.id)}
              onDoubleClick={() => setRenaming(tab)}
              onKeyDown={(event) => onKeyDown(event, tab, index)}
            >
              <span className="truncate">{tab.name}</span>
              {tabs.length > 1 && (
                // Pointer only; from the keyboard, Delete closes the focused tab.
                <span
                  aria-hidden
                  title="Close tab"
                  className="rounded-sm p-0.5 opacity-60 hover:bg-muted hover:opacity-100"
                  onClick={(event) => {
                    event.stopPropagation();
                    closeTab(tab.id);
                  }}
                >
                  <X className="size-3" />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="mb-0.5"
        aria-label="New tab"
        title="New tab"
        onClick={() => addTab()}
      >
        <Plus aria-hidden />
      </Button>
      <RenameDialog tab={renaming} onClose={() => setRenaming(null)} />
    </div>
  );
}
