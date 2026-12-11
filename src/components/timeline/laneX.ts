// Shared by the timeline's lanes.

/** Pixel x within the lane area for a pointer event. */
export const laneX = (e: { clientX: number }, el: HTMLElement) => e.clientX - el.getBoundingClientRect().left;
