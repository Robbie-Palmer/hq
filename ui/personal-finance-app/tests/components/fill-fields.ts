import { fireEvent, screen } from "@testing-library/react";

// Set up a form in one change per field. Use userEvent for keyboard and focus behaviour.
export function fillFields(values: Record<string, string | number>) {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}
