import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { importFiles, importPastedTable } from "./catalog";
import { FileDropOverlay } from "./FileDropOverlay";

vi.mock("./catalog", () => ({
  importFiles: vi.fn(),
  importPastedTable: vi.fn(),
  isPastedTable: (text: string) => text.includes("\t"),
}));

const hint = () => screen.queryByText("Drop files to import them as tables");

/** Fires a drag event on the window. jsdom has no DragEvent, so the data is attached by hand. */
function drag(type: string, types: string[], files: File[] = []) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types, files } });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("FileDropOverlay", () => {
  it("shows while files are dragged over the window", () => {
    render(<FileDropOverlay />);
    expect(hint()).not.toBeInTheDocument();

    drag("dragenter", ["Files"]);
    expect(hint()).toBeInTheDocument();
  });

  it("stays while a nested element is still under the drag", () => {
    render(<FileDropOverlay />);

    drag("dragenter", ["Files"]);
    drag("dragenter", ["Files"]);
    drag("dragleave", ["Files"]);
    expect(hint()).toBeInTheDocument();
  });

  it("hides once the drag has left the window", () => {
    render(<FileDropOverlay />);

    drag("dragenter", ["Files"]);
    drag("dragenter", ["Files"]);
    drag("dragleave", ["Files"]);
    drag("dragleave", ["Files"]);
    expect(hint()).not.toBeInTheDocument();
  });

  it("ignores drags that carry no files", () => {
    render(<FileDropOverlay />);

    drag("dragenter", ["text/plain"]);
    expect(hint()).not.toBeInTheDocument();
  });

  it("hides on drop and imports the dropped files", () => {
    render(<FileDropOverlay />);
    const file = new File(["id\n1\n"], "orders.csv");

    drag("dragenter", ["Files"]);
    drag("drop", ["Files"], [file]);
    expect(hint()).not.toBeInTheDocument();
    expect(importFiles).toHaveBeenCalledWith([file]);
  });

  /** Pastes `text` into `target`. jsdom has no ClipboardEvent, so the data is attached by hand. */
  function paste(target: EventTarget, text: string): Event {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    target.dispatchEvent(event);
    return event;
  }

  it("imports tab-separated text pasted outside a text field as a table", () => {
    render(<FileDropOverlay />);

    const event = paste(document.body, "id\tname\n1\tpress\n");

    expect(importPastedTable).toHaveBeenCalledWith("id\tname\n1\tpress\n");
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves pastes into the editor or a field, and text that isn't a table, alone", () => {
    render(
      <>
        <div contentEditable suppressContentEditableWarning>
          <span>editor</span>
        </div>
        <input aria-label="field" />
      </>,
    );
    render(<FileDropOverlay />);

    const pastes = [
      paste(screen.getByText("editor"), "a\tb\n"),
      paste(screen.getByRole("textbox", { name: "field" }), "a\tb\n"),
      paste(document.body, "SELECT 1"),
    ];

    expect(importPastedTable).not.toHaveBeenCalled();
    expect(pastes.map((event) => event.defaultPrevented)).toEqual([false, false, false]);
  });
});
