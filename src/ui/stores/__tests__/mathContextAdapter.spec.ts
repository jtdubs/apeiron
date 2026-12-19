import { describe, it, expect, beforeEach } from 'vitest';
import { buildMathContext } from '../mathContextAdapter';
import { calculateMaxIter, viewportStore, type ViewportState } from '../viewportStore';
import { renderStore, type RenderState } from '../renderStore';
import { floatExpFromNumber } from '../../../util/floatExp';

describe('mathContextAdapter', () => {
  let mockState: ViewportState;
  let mockTheme: RenderState;

  beforeEach(() => {
    mockState = {
      ...viewportStore.getState(),
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-1.0',
      anchorCi: '0.5',
      deltaZr: 0.1,
      deltaZi: 0.1,
      deltaCr: 0.1,
      deltaCi: 0.1,
      sliceAngle: 0,
      zoom: 1.0,
      exponent: 2,
      paletteMaxIter: 500,
      interactionState: 'STATIC',
    };

    mockTheme = {
      ...renderStore.getState(),
      renderMode: 'f32',
    };
  });

  it('builds standard f32 context accurately', () => {
    const ctx = buildMathContext(mockState, mockTheme);

    // In f32, coordinates are anchor + delta
    expect(ctx.zr).toBeCloseTo(0.1);
    expect(ctx.zi).toBeCloseTo(0.1);
    expect(ctx.cr).toBeCloseTo(-0.9); // -1.0 + 0.1
    expect(ctx.ci).toBeCloseTo(0.6);
    expect(ctx.paletteMaxIter).toBe(500);
    expect(ctx.computeMaxIter).toBe(500); // Because STATIC
    expect(ctx.skipIter).toBe(0);
  });

  it('applies interaction throttling appropriately', () => {
    mockState.interactionState = 'INTERACT_SAFE';
    mockState.paletteMaxIter = 1000;

    const interactFloor = calculateMaxIter(1.0); // e.g. 150
    const expectedYield = Math.max(interactFloor, Math.floor(1000 * 0.33)); // 330

    const ctx = buildMathContext(mockState, mockTheme);

    expect(ctx.paletteMaxIter).toBe(1000);
    expect(ctx.computeMaxIter).toBe(expectedYield);
  });

  it('threads roll and projectionMode into MathContext', () => {
    mockState.roll = Math.PI / 4;
    mockState.projectionMode = 'expmap';

    const ctx = buildMathContext(mockState, mockTheme);
    expect(ctx.roll).toBeCloseTo(Math.PI / 4, 12);
    expect(ctx.projectionMode).toBe('expmap');
  });
});

describe('viewportStore roll and projectionMode state', () => {
  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0, 0, 0, 0, 1.5, 0, 2.0, 0, 'planar');
    viewportStore.getState().setInteractionTool('pan');
  });

  it('normalizes roll via setRoll, adjustRoll, and resetRoll', () => {
    const store = viewportStore.getState();
    store.setRoll(3 * Math.PI);
    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI, 12);

    store.adjustRoll(Math.PI / 2);
    expect(viewportStore.getState().roll).toBeCloseTo(-Math.PI / 2, 12);

    store.setRoll(-0);
    expect(Object.is(viewportStore.getState().roll, 0)).toBe(true);

    store.setRoll(0.5);
    store.resetRoll();
    expect(viewportStore.getState().roll).toBe(0);
  });

  it('invalidates deep orbit and resets box-zoom tool when toggling projectionMode', () => {
    viewportStore.setState({
      hasDeepOrbit: true,
      lastLandmarkResult: {
        kind: 'nucleus',
        period: 3,
        preperiod: 0,
        sizeExp: floatExpFromNumber(0.019),
        converged: true,
        cr: '-1.75487766624669276',
        ci: '0.0',
      },
      interactionTool: 'box-zoom',
    });

    // No-op when mode is unchanged
    viewportStore.getState().setProjectionMode('planar');
    expect(viewportStore.getState().hasDeepOrbit).toBe(true);
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');

    // Switching to expmap invalidates deep orbit, clears landmark result, and resets tool to pan
    viewportStore.getState().setProjectionMode('expmap');
    expect(viewportStore.getState().projectionMode).toBe('expmap');
    expect(viewportStore.getState().hasDeepOrbit).toBe(false);
    expect(viewportStore.getState().lastLandmarkResult).toBeNull();
    expect(viewportStore.getState().interactionTool).toBe('pan');

    // Switching back to planar invalidates deep orbit again
    viewportStore.setState({ hasDeepOrbit: true });
    viewportStore.getState().setProjectionMode('planar');
    expect(viewportStore.getState().projectionMode).toBe('planar');
    expect(viewportStore.getState().hasDeepOrbit).toBe(false);
  });

  it('preserves roll and projectionMode when omitted from setAnchorsAndDeltas', () => {
    viewportStore.getState().setRoll(0.75);
    viewportStore.getState().setProjectionMode('expmap');

    // Omitting trailing roll & projectionMode preserves both
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.5', '0.2', 0, 0, 0, 0, 0.25, 0, 2.0);
    expect(viewportStore.getState().roll).toBeCloseTo(0.75, 12);
    expect(viewportStore.getState().projectionMode).toBe('expmap');

    // Explicitly passing roll & projectionMode updates them and resets box-zoom when entering expmap
    viewportStore.getState().setProjectionMode('planar');
    viewportStore.getState().setInteractionTool('box-zoom');
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.5',
        '0.2',
        0,
        0,
        0,
        0,
        0.25,
        0,
        2.0,
        3 * Math.PI,
        'expmap',
      );
    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI, 12);
    expect(viewportStore.getState().projectionMode).toBe('expmap');
    expect(viewportStore.getState().interactionTool).toBe('pan');
  });
});
