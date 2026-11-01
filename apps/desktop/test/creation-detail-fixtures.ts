import { fireEvent, screen, within } from "@testing-library/react";

/** Follow the product's explicit View entry before exercising work controls. */
export function openCreationDetails(): HTMLElement {
  const existing = document.querySelector<HTMLDialogElement>("dialog.conversation-detail-dialog");
  if (existing) return existing;
  fireEvent.click(screen.getByRole("button", { name: /^(?:查看当前作品|View Current work)/ }));
  return screen.getByRole("dialog");
}

export function openPlanDetails(index = -1): HTMLElement {
  const existing = document.querySelector<HTMLDialogElement>("dialog.conversation-detail-dialog");
  if (existing) return existing;
  const views = screen.getAllByRole("button", { name: /^(?:查看计划审阅|View Plan review)/ });
  fireEvent.click(views.at(index)!);
  return screen.getByRole("dialog");
}

export async function creationControl(name: string): Promise<HTMLElement> {
  await screen.findByRole("button", { name: /^(?:查看当前作品|View Current work)/ });
  return within(openCreationDetails()).findByRole("button", { name });
}
