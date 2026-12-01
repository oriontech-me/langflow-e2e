import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The inline editor a TableInput cell renders when its column is bound to the
 * global-variable picker (`colDef.context.globalVariable` in upstream
 * `tableAutoCellRender`, which renders `InputGlobalComponent` with
 * `id="string-reader-global"`). The component has options (the variable list), so
 * its input is the popover variant and carries `data-testid="popover-anchor-<id>"`
 * — measured on `1.14.0.dev44`, not read off the id.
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
 * fails here instead of matching somewhere else in the dialog. The whole attempt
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
  if ((await inline.count()) > 0) {
    await expect(inline).toHaveValue(value, { timeout });
    return;
  }
  await expect(
    cellLocator.getByRole("button", { name: value, exact: true }),
  ).toBeVisible({ timeout });
}
