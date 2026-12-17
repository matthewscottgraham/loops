//! The audio thread never allocates or frees memory.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::{BANK, RATE, content};
use loops_runtime::Runtime;

thread_local! {
    static WATCHING: Cell<bool> = const { Cell::new(false) };
    static COUNT: Cell<usize> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if WATCHING.get() {
        COUNT.set(COUNT.get() + 1);
    }
}

// SAFETY: it hands everything to the system's allocator.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        count();
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        count();
        unsafe { System.realloc(ptr, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

#[test]
fn rendering_never_allocates_or_frees() {
    WATCHING.set(true);
    drop(std::hint::black_box(vec![1u8]));
    WATCHING.set(false);
    assert_eq!(COUNT.replace(0), 2, "the counter doesn't count");
    let runtime = Runtime::new(RATE).unwrap();
    let mut out = vec![0f32; 1024];
    let mut render = |seconds: f64| {
        for _ in 0..(seconds * f64::from(RATE) / 512.0) as usize {
            WATCHING.set(true);
            runtime.render(512, |i, l, r| out[i * 2..][..2].copy_from_slice(&[l, r]));
            WATCHING.set(false);
        }
    };
    render(0.1);
    for _ in 0..2 {
        // Taking up a bank, and letting the one before go.
        runtime.load_bank(&BANK).unwrap();
        render(0.1);
        for signal in (0..content().signals.len()).chain([0, 3, 1, 1, 0, 4]) {
            runtime.signal(signal);
            runtime.set_parameter(0, 0.1 * signal as f32);
            render(1.7);
        }
        // Nobody collects events, so they overflow; nor does anyone make a call.
        runtime.signal(0);
        render(20.0);
    }
    assert_eq!(COUNT.get(), 0);
}
