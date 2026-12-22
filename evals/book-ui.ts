import type { Page } from "playwright";

/** The same add-photo menu is reachable from the active upload or the book actions. */
export async function openBookPhotoSources(page: Page, input: "pointer" | "keyboard" = "pointer") {
  const add = page.getByRole("button", { name: "Add photos", exact: true });
  const activate = input === "keyboard" ? (control: typeof add) => control.press("Enter") : (control: typeof add) => control.click();
  if (await add.isVisible()) {
    await activate(add);
    await page.locator("#photo-sources").waitFor();
    return add;
  }
  const actions = page.locator('summary[aria-label="Book actions"]');
  await activate(actions);
  await activate(page.getByRole("link", { name: "Add photos", exact: true }));
  await page.locator("#photo-sources").waitFor();
  return actions;
}
