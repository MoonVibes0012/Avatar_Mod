//! ============================================================================
//! INPUT MANAGER (native-engine/src/input_manager.rs)
//! ============================================================================
//! Mengelola input sentuhan (Touch) dan gestur (Drag & Pinch).

use crate::playcanvas_core::Vec2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TouchAction {
    Down,
    Move,
    Up,
    Cancel,
}

#[derive(Debug, Clone, Copy)]
pub struct TouchInput {
    pub action: TouchAction,
    pub pointer_id: u64,
    pub x: f32,
    pub y: f32,
}

pub struct InputManager {
    touches: Vec<(u64, Vec2)>,
    
    // State untuk Drag (1 Jari)
    pub drag_delta: Vec2,
    pub is_dragging: bool,
    last_drag_pos: Vec2,

    // State untuk Pinch (2 Jari)
    pub pinch_delta: f32,
    pub is_pinching: bool,
    last_pinch_dist: f32,
}

impl Default for InputManager {
    fn default() -> Self { Self::new() }
}

impl InputManager {
    pub fn new() -> Self {
        Self {
            touches: Vec::new(),
            drag_delta: Vec2::ZERO,
            is_dragging: false,
            last_drag_pos: Vec2::ZERO,
            pinch_delta: 0.0,
            is_pinching: false,
            last_pinch_dist: 0.0,
        }
    }

    /// Dipanggil di awal setiap frame untuk mereset delta
    pub fn begin_frame(&mut self) {
        self.drag_delta = Vec2::ZERO;
        self.pinch_delta = 0.0;
    }

    /// Menerima input mentah dari Android (android-activity)
    pub fn handle_touch(&mut self, input: TouchInput) {
        match input.action {
            TouchAction::Down => {
                self.touches.retain(|(id, _)| *id != input.pointer_id);
                self.touches.push((input.pointer_id, Vec2::new(input.x, input.y)));
                self.update_gestures();
            }
            TouchAction::Move => {
                if let Some(t) = self.touches.iter_mut().find(|(id, _)| *id == input.pointer_id) {
                    t.1.x = input.x;
                    t.1.y = input.y;
                }
                self.update_gestures();
            }
            TouchAction::Up | TouchAction::Cancel => {
                self.touches.retain(|(id, _)| *id != input.pointer_id);
                self.update_gestures();
            }
        }
    }

    fn update_gestures(&mut self) {
        // --- 1 JARI (DRAG / ROTATE) ---
        if self.touches.len() == 1 {
            let pos = self.touches[0].1;
            if self.is_dragging {
                self.drag_delta.x = pos.x - self.last_drag_pos.x;
                self.drag_delta.y = pos.y - self.last_drag_pos.y;
            } else {
                self.is_dragging = true;
                self.drag_delta = Vec2::ZERO;
            }
            self.last_drag_pos = pos;
            self.is_pinching = false;
        } 
        // --- 2 JARI (PINCH / ZOOM) ---
        else if self.touches.len() == 2 {
            let p1 = self.touches[0].1;
            let p2 = self.touches[1].1;
            let dx = p1.x - p2.x;
            let dy = p1.y - p2.y;
            let dist = (dx * dx + dy * dy).sqrt();

            if self.is_pinching {
                self.pinch_delta = dist - self.last_pinch_dist;
            } else {
                self.is_pinching = true;
                self.pinch_delta = 0.0;
            }
            self.last_pinch_dist = dist;
            self.is_dragging = false;
        } 
        // --- 0 JARI (LEPAS) ---
        else {
            self.is_dragging = false;
            self.is_pinching = false;
            self.drag_delta = Vec2::ZERO;
            self.pinch_delta = 0.0;
        }
    }
}