import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Crasher({ shouldThrow, message = "boom" }: { shouldThrow: boolean; message?: string }) {
  if (shouldThrow) {
    throw new Error(message);
  }
  return <div>recovered-content</div>;
}

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("catches render errors and recovers on retry", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onReset = vi.fn();
    let broken = true;

    const { rerender } = render(
      <ErrorBoundary name="TestPanel" onReset={onReset}>
        <Crasher shouldThrow={broken} />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    broken = false;
    rerender(
      <ErrorBoundary name="TestPanel" onReset={onReset}>
        <Crasher shouldThrow={broken} />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("recovered-content")).toBeInTheDocument();
  });

  it("shows chunk refresh hint when dynamic import fails", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary name="LazyTab">
        <Crasher shouldThrow message="Failed to fetch dynamically imported module: /gallery/assets/Chunk.js" />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Assets Updated");
    expect(screen.getByRole("button", { name: /Reload/i })).toBeInTheDocument();
  });
});
