import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { QueryTabs } from "./QueryTabs";
import { activeTab, addTab, getTabs, resetTabs } from "./tabs";

function renderTabs(count = 1) {
  for (let i = 1; i < count; i++) addTab();
  render(<QueryTabs panelId="query-panel" />);
}

function tabAt(index: number) {
  const found = screen.getAllByRole("tab")[index];
  if (!found) throw new Error(`No tab at index ${index}`);
  return found;
}

function tabNames() {
  return getTabs().tabs.map(({ name }) => name);
}

describe("QueryTabs", () => {
  afterEach(() => resetTabs());

  it("selects the clicked tab", async () => {
    renderTabs(3);
    await userEvent.click(tabAt(0));
    expect(activeTab().name).toBe("Query 1");
    expect(tabAt(0)).toHaveAttribute("aria-selected", "true");
    expect(tabAt(1)).toHaveAttribute("aria-selected", "false");
  });

  it("adds a tab from the New tab button and switches to it", async () => {
    renderTabs(1);
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(tabNames()).toEqual(["Query 1", "Query 2"]);
    expect(activeTab().name).toBe("Query 2");
    expect(tabAt(1)).toHaveAttribute("aria-selected", "true");
  });

  it("moves with ArrowRight and ArrowLeft, wrapping at both ends, focus following", async () => {
    renderTabs(3);
    const user = userEvent.setup();
    tabAt(2).focus();
    await user.keyboard("{ArrowRight}");
    expect(activeTab().name).toBe("Query 1");
    expect(tabAt(0)).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(activeTab().name).toBe("Query 3");
    expect(tabAt(2)).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(activeTab().name).toBe("Query 2");
    expect(tabAt(1)).toHaveFocus();
  });

  it("jumps to the first and last tab with Home and End", async () => {
    renderTabs(3);
    const user = userEvent.setup();
    tabAt(1).focus();
    await user.keyboard("{Home}");
    expect(activeTab().name).toBe("Query 1");
    await user.keyboard("{End}");
    expect(activeTab().name).toBe("Query 3");
    expect(tabAt(2)).toHaveFocus();
  });

  it("renames the tab from F2 and saving", async () => {
    renderTabs(2);
    const user = userEvent.setup();
    tabAt(1).focus();
    await user.keyboard("{F2}");
    const input = await screen.findByLabelText("Name");
    expect(input).toHaveValue("Query 2");
    await user.clear(input);
    await user.type(input, "Downtime");
    await user.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(tabNames()).toEqual(["Query 1", "Downtime"]);
  });

  it("renames the tab from a double-click", async () => {
    renderTabs(2);
    const user = userEvent.setup();
    await user.dblClick(tabAt(0));
    expect(await screen.findByLabelText("Name")).toHaveValue("Query 1");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(tabNames()).toEqual(["Query 1", "Query 2"]);
  });

  it("closes the focused tab with Delete when more than one tab is open", async () => {
    renderTabs(3);
    const user = userEvent.setup();
    await user.click(tabAt(1));
    await user.keyboard("{Delete}");
    expect(tabNames()).toEqual(["Query 1", "Query 3"]);
    expect(activeTab().name).toBe("Query 3");
  });

  it("does not close the only tab with Delete", async () => {
    renderTabs(1);
    const user = userEvent.setup();
    tabAt(0).focus();
    await user.keyboard("{Delete}");
    expect(tabNames()).toEqual(["Query 1"]);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("switches tabs with Alt+PageDown and Alt+PageUp, wrapping at both ends", async () => {
    renderTabs(3);
    const user = userEvent.setup();
    await user.click(tabAt(0));
    await user.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(activeTab().name).toBe("Query 2");
    await user.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(activeTab().name).toBe("Query 3");
    await user.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(activeTab().name).toBe("Query 1");
    await user.keyboard("{Alt>}{PageUp}{/Alt}");
    expect(activeTab().name).toBe("Query 3");
  });

  it("does not switch tabs with a plain PageDown", async () => {
    renderTabs(3);
    const user = userEvent.setup();
    await user.click(tabAt(0));
    await user.keyboard("{PageDown}");
    expect(activeTab().name).toBe("Query 1");
  });

  it("does not switch tabs with Alt+PageDown while a dialog is open", async () => {
    renderTabs(2);
    const user = userEvent.setup();
    tabAt(1).focus();
    await user.keyboard("{F2}");
    await screen.findByLabelText("Name");
    await user.keyboard("{Alt>}{PageDown}{/Alt}");
    expect(activeTab().name).toBe("Query 2");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
