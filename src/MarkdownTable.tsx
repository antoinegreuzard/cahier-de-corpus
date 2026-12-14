import { useEffect, useRef, useState, type ReactNode } from "react";

export function MarkdownTable({ children }: { children?: ReactNode }) {
  const scroll = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const update = () =>
      setScrollable(element.scrollWidth > element.clientWidth + 1);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    update();
    return () => observer.disconnect();
  }, []);
  return (
    <div className="markdown-table">
      {scrollable && (
        <p className="table-scroll-hint">
          Faites défiler le tableau horizontalement pour voir toutes les
          colonnes.
        </p>
      )}
      <div
        ref={scroll}
        className="table-scroll"
        role={scrollable ? "region" : undefined}
        aria-label={scrollable ? "Tableau défilant horizontalement" : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        <table>{children}</table>
      </div>
    </div>
  );
}
