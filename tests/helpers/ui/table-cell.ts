import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The inline editor a TableInput cell renders when its column is bound to the
 * global-variable picker (`colDef.context.globalVariable` in upstream
 * `tableAutoCellRender`, which renders `InputGlobalComponent` with
 * `id="string-reader-global"`). `InputComponent` renders every non-form input
 * through `CustomInputPopover` with `id="popover-anchor-<id>"`, which becomes the
 * input's `data-testid` — measured on `1.14.0.dev44`, not read off the id.
 *
 * Upstream langflow-ai/langflow#16706 (`70889377a2`, on `release-1.14.0`
 * 2026-11-30, first shipped in nightly `1.14.0.dev44`) marked the VALUE column of
 * the API Request headers/body tables (and the URL component's headers) as
 * `load_from_db`, so those cells stopped opening the "View Text" dialog and became
 * this inline input. KEY cells still open the dialog (#2599).
 */
const INLINE_CELL_INPUT = "popover-anchor-string-reader-global";

/**
 * Write `value` into one cell of a TableInput's editing dialog and assert it
 * landed in THAT cell, whichever editor the cell renders:
 *
 * - **Inline input** (global-variable column, see above): fill it and assert the
 *   cell's own input holds the value.
 * - **"View Text" dialog** (plain string column): coordinate-click the cell (the
 *   ag-grid cell is not a plain input), fill the dialog's `textarea`, click its
 *   Save, and assert the value renders back as a button inside the same cell.
 *
 * Both assertions are cell-scoped, so a value that lands in another row or column
 * fails here instead of matching somewhere else in the dialog. The inline check
 * proves the input took the text, NOT that the grid's row data did: the input
 * shows its own local state, and Cancel discards the row edits anyway. A spec that
 * needs the value committed must Save and read the flow back. The whole attempt
 * retries under `toPass()` because ag-grid re-renders cells while the node's
 * `TableNodeComponent` effects settle.
 *
 * Which editor a cell renders is read from the cell at call time rather than
 * fixed per column: the suite also runs against released versions that predate
 * #16706, where every cell opens the dialog.
 */
export async function fillTableCell(
  page: Page,
  cellLocator: Locator,
  value: string,
): Promise<void> {
  await expect(async () => {
    const inline = cellLocator.getByTestId(INLINE_CELL_INPUT);
    if ((await inline.count()) > 0) {
      await inline.fill(value, { timeout: 2000 });
      await expectTableCellValue(cellLocator, value, 2000);
      return;
    }
    await fillViaViewTextDialog(page, cellLocator, value);
  }).toPass({ timeout: 40000 });
}

async function fillViaViewTextDialog(
  page: Page,
  cellLocator: Locator,
  value: string,
): Promise<void> {
  if (!(await page.getByTestId("textarea").isVisible())) {
    // A cell that renders some OTHER inline input never opens the dialog, and the
    // wait below would time out on `textarea` — the exact signature of #2599, which
    // sends the next triage back to the start. Name it instead. The known inline
    // input is excluded: it can mount between `fillTableCell`'s check and this one
    // while ag-grid rebuilds the row, and the next `toPass` attempt handles it.
    const unknownInput = cellLocator.locator(
      `input:not([type=checkbox]):not([data-testid="${INLINE_CELL_INPUT}"])`,
    );
    if ((await cellLocator.getByTestId(INLINE_CELL_INPUT).count()) > 0) {
      throw new Error("table cell re-rendered into the inline editor; retrying");
    }
    if ((await unknownInput.count()) > 0) {
      throw new Error(
        `table cell renders an inline input that is not \`${INLINE_CELL_INPUT}\` — ` +
          "the cell editor changed upstream (see #2599); update INLINE_CELL_INPUT",
      );
    }
    let coords: { x: number; y: number } | null = null;
    try {
      coords = await cellLocator.evaluate(
        (el: Element) => {
          const rect = el.getBoundingClientRect();
          return rect.width
            ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
            : null;
        },
        null,
        { timeout: 500 },
      );
    } catch {
      coords = null;
    }
    if (!coords) throw new Error("Cell not found or not rendered");
    await page.mouse.click(coords.x, coords.y);
    await expect(page.getByTestId("textarea")).toBeAttached({ timeout: 2000 });
  }
  await page.getByTestId("textarea").fill(value, { timeout: 2000 });
  const saveCoords = await page.evaluate(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    const vt = dialogs.find((d) => d.querySelector('[data-testid="textarea"]'));
    if (!vt) return null;
    const btn = Array.from(vt.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Save"),
    );
    if (!btn) return null;
    const rect = (btn as HTMLElement).getBoundingClientRect();
    return rect.width
      ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      : null;
  });
  if (!saveCoords) throw new Error("Save button not found in View Text dialog");
  await page.mouse.click(saveCoords.x, saveCoords.y);
  await expect(page.getByTestId("textarea")).toHaveCount(0, { timeout: 3000 });
  await expectTableCellValue(cellLocator, value, 5000);
}

/**
 * Assert one TableInput cell shows `value`, in whichever form the cell renders it:
 * the inline input's value for a global-variable column (#16706, see
 * `INLINE_CELL_INPUT`), or a button named `value` for a plain string cell.
 * Cell-scoped in both forms, so a value shown in another row or column does not
 * satisfy it.
 */
export async function expectTableCellValue(
  cellLocator: Locator,
  value: string,
  timeout = 5000,
): Promise<void> {
  const inline = cellLocator.getByTestId(INLINE_CELL_INPUT);
  const button = cellLocator.getByRole("button", { name: value, exact: true });
  // Wait for the cell to render one of the two forms before choosing, so a cell
  // still mounting (e.g. right after a reload) is not read as the button form.
  await expect(inline.or(button)).toBeVisible({ timeout });
  if ((await inline.count()) > 0) {
    await expect(inline).toHaveValue(value, { timeout });
    return;
  }
  await expect(button).toBeVisible({ timeout });
}
