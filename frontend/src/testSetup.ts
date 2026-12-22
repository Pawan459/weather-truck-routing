import "@testing-library/jest-dom/vitest";

// jsdom cannot draw. Say so quietly, the way a browser without WebGL would.
HTMLCanvasElement.prototype.getContext = () => null;
