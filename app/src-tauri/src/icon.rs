// The tray icon is drawn here rather than shipped as files: the same cross, coloured by how things are.

use crate::watch::Level;
use tauri::image::Image;

const SIZE: u32 = 32;

pub fn draw(level: Level) -> Image<'static> {
    let (r, g, b) = match level {
        Level::Calm => (22, 163, 74),
        Level::Attention => (217, 150, 6),
        Level::Trouble => (220, 38, 38),
    };
    let n = SIZE as f32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 + 0.5 - n / 2.0;
            let dy = y as f32 + 0.5 - n / 2.0;
            // edge softened over a pixel so it doesn't look jagged at tray size
            let alpha = (n * 0.47 - (dx * dx + dy * dy).sqrt() + 0.5).clamp(0.0, 1.0);
            if alpha == 0.0 {
                continue;
            }
            let (arm, len) = (n * 0.11, n * 0.28);
            let cross = (dx.abs() < arm && dy.abs() < len) || (dy.abs() < arm && dx.abs() < len);
            let i = ((y * SIZE + x) * 4) as usize;
            let (cr, cg, cb) = if cross { (255, 255, 255) } else { (r, g, b) };
            rgba[i..i + 4].copy_from_slice(&[cr, cg, cb, (alpha * 255.0) as u8]);
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
}
