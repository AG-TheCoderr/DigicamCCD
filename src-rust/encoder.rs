use crc32fast::Hasher as Crc32;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Write;

use crate::pipeline::validate_rgba_dims;

/// Metadata key-value pairs embedded in PNG (tEXt chunks) and JPEG (EXIF IFD0 + ExifIFD).
#[derive(Clone, Debug, Default)]
pub struct ImageMetadata {
    pub entries: Vec<(String, String)>,
}

impl ImageMetadata {
    pub fn parse_kv(raw: &str) -> Self {
        let mut entries = Vec::new();
        for line in raw.lines() {
            if let Some((k, v)) = line.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                if !key.is_empty() && !val.is_empty() {
                    entries.push((key.to_string(), val.to_string()));
                }
            }
        }
        Self { entries }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }
}

// ============================================================================
// PNG ENCODER (Full-resolution 8-bit RGBA with Sub filter + tEXt metadata)
// ============================================================================

pub fn encode_png(rgba: &[u8], width: u32, height: u32, meta: &ImageMetadata) -> Result<Vec<u8>, i32> {
    validate_rgba_dims(width, height, rgba.len())?;
    let w = width as usize;
    let h = height as usize;

    let mut out = Vec::with_capacity(w * h * 2 + 256);
    out.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0; // deflate
    ihdr[11] = 0; // adaptive filter
    ihdr[12] = 0; // non-interlaced
    write_png_chunk(&mut out, b"IHDR", &ihdr);

    // tEXt metadata chunks (capture metadata + separate ProcessingProfile)
    for (k, v) in &meta.entries {
        let key_clean: String = k
            .chars()
            .filter(|c| c.is_ascii() && *c != '\0')
            .take(79)
            .collect();
        if !key_clean.is_empty() {
            let mut payload = Vec::with_capacity(key_clean.len() + 1 + v.len());
            payload.extend_from_slice(key_clean.as_bytes());
            payload.push(0);
            payload.extend_from_slice(v.as_bytes());
            write_png_chunk(&mut out, b"tEXt", &payload);
        }
    }

    let stride = w * 4;
    let mut raw = Vec::with_capacity((stride + 1) * h);
    for y in 0..h {
        raw.push(1); // Sub filter
        let row = &rgba[y * stride..(y + 1) * stride];
        for x in 0..stride {
            let left = if x >= 4 { row[x - 4] } else { 0 };
            raw.push(row[x].wrapping_sub(left));
        }
    }

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    let _ = encoder.write_all(&raw);
    let compressed = encoder.finish().unwrap_or_default();
    write_png_chunk(&mut out, b"IDAT", &compressed);
    write_png_chunk(&mut out, b"IEND", &[]);

    Ok(out)
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut crc = Crc32::new();
    crc.update(chunk_type);
    crc.update(data);
    out.extend_from_slice(&crc.finalize().to_be_bytes());
}

// ============================================================================
// FAST BASELINE SEQUENTIAL JPEG ENCODER (AAN Fast DCT + Full EXIF IFD0/ExifIFD)
// ============================================================================

const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27,
    20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58,
    59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const AAN_SCALE: [f32; 8] = [
    1.0,
    1.387039845,
    1.306562965,
    1.175875602,
    1.0,
    0.785694958,
    0.541196100,
    0.275899379,
];

const STD_LUMA_QUANT: [u8; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69,
    56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104,
    113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const STD_CHROMA_QUANT: [u8; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99,
    99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

const STD_DC_LUMA_NRCODES: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_LUMA_VALUES: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const STD_DC_CHROMA_NRCODES: [u8; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_CHROMA_VALUES: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const STD_AC_LUMA_NRCODES: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_LUMA_VALUES: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61,
    0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52,
    0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25,
    0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45,
    0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
    0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83,
    0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99,
    0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
    0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3,
    0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8,
    0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

const STD_AC_CHROMA_NRCODES: [u8; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_CHROMA_VALUES: [u8; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61,
    0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33,
    0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18,
    0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44,
    0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63,
    0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a,
    0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97,
    0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
    0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
    0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7,
    0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

fn build_huffman_table(nrcodes: &[u8; 16], values: &[u8]) -> [(u16, u8); 256] {
    let mut table = [(0u16, 0u8); 256];
    let mut code: u16 = 0;
    let mut idx = 0usize;
    for bits in 1..=16 {
        let count = nrcodes[bits - 1] as usize;
        for _ in 0..count {
            let sym = values[idx] as usize;
            table[sym] = (code, bits as u8);
            code += 1;
            idx += 1;
        }
        code <<= 1;
    }
    table
}

struct BitWriter {
    buf: Vec<u8>,
    bit_buf: u32,
    bit_count: u8,
}

impl BitWriter {
    fn new(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
            bit_buf: 0,
            bit_count: 0,
        }
    }

    #[inline(always)]
    fn write_bits(&mut self, value: u16, length: u8) {
        self.bit_buf = (self.bit_buf << length) | (value as u32 & ((1u32 << length) - 1));
        self.bit_count += length;
        while self.bit_count >= 8 {
            self.bit_count -= 8;
            let byte = ((self.bit_buf >> self.bit_count) & 0xFF) as u8;
            self.buf.push(byte);
            if byte == 0xFF {
                self.buf.push(0x00);
            }
        }
    }

    fn flush(&mut self) {
        if self.bit_count > 0 {
            let pad = 8 - self.bit_count;
            self.write_bits((1u16 << pad) - 1, pad);
        }
    }
}

pub fn encode_jpeg(
    rgba: &[u8],
    width: u32,
    height: u32,
    quality: u8,
    meta: &ImageMetadata,
) -> Result<Vec<u8>, i32> {
    validate_rgba_dims(width, height, rgba.len())?;
    if width > 65535 || height > 65535 {
        return Err(-1);
    }

    let w = width as usize;
    let h = height as usize;
    let q = quality.clamp(1, 100) as i32;
    let scale = if q < 50 { 5000 / q } else { 200 - q * 2 };

    let mut q_luma = [0u8; 64];
    let mut q_chroma = [0u8; 64];
    let mut inv_q_luma = [0.0f32; 64];
    let mut inv_q_chroma = [0.0f32; 64];

    for i in 0..64 {
        let lv = ((STD_LUMA_QUANT[i] as i32 * scale + 50) / 100).clamp(1, 255) as u8;
        let cv = ((STD_CHROMA_QUANT[i] as i32 * scale + 50) / 100).clamp(1, 255) as u8;
        q_luma[i] = lv;
        q_chroma[i] = cv;
        let row = i / 8;
        let col = i % 8;
        let aan = AAN_SCALE[row] * AAN_SCALE[col] * 8.0;
        inv_q_luma[i] = 1.0 / (lv as f32 * aan);
        inv_q_chroma[i] = 1.0 / (cv as f32 * aan);
    }

    let mut out = Vec::with_capacity(w * h / 3 + 2048);

    // SOI
    out.extend_from_slice(&[0xFF, 0xD8]);

    // JFIF APP0
    out.extend_from_slice(&[
        0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
        0x01, 0x00, 0x00,
    ]);

    // EXIF APP1 (IFD0 + ExifIFD)
    if !meta.entries.is_empty() {
        let exif = build_exif_app1(meta);
        if !exif.is_empty() {
            out.extend_from_slice(&exif);
        }
    }

    write_dqt(&mut out, 0, &q_luma);
    write_dqt(&mut out, 1, &q_chroma);

    // SOF0 (Baseline DCT, 8-bit, 4:4:4 YCbCr)
    out.extend_from_slice(&[0xFF, 0xC0, 0x00, 17, 8]);
    out.extend_from_slice(&(height as u16).to_be_bytes());
    out.extend_from_slice(&(width as u16).to_be_bytes());
    out.extend_from_slice(&[3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);

    write_dht(&mut out, 0x00, &STD_DC_LUMA_NRCODES, &STD_DC_LUMA_VALUES);
    write_dht(&mut out, 0x10, &STD_AC_LUMA_NRCODES, &STD_AC_LUMA_VALUES);
    write_dht(&mut out, 0x01, &STD_DC_CHROMA_NRCODES, &STD_DC_CHROMA_VALUES);
    write_dht(&mut out, 0x11, &STD_AC_CHROMA_NRCODES, &STD_AC_CHROMA_VALUES);

    // SOS
    out.extend_from_slice(&[
        0xFF, 0xDA, 0x00, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3F, 0x00,
    ]);

    let dc_luma = build_huffman_table(&STD_DC_LUMA_NRCODES, &STD_DC_LUMA_VALUES);
    let ac_luma = build_huffman_table(&STD_AC_LUMA_NRCODES, &STD_AC_LUMA_VALUES);
    let dc_chroma = build_huffman_table(&STD_DC_CHROMA_NRCODES, &STD_DC_CHROMA_VALUES);
    let ac_chroma = build_huffman_table(&STD_AC_CHROMA_NRCODES, &STD_AC_CHROMA_VALUES);

    let mut bw = BitWriter::new(w * h / 3);
    let mut prev_y = 0i32;
    let mut prev_cb = 0i32;
    let mut prev_cr = 0i32;

    let mut blk_y = [0.0f32; 64];
    let mut blk_cb = [0.0f32; 64];
    let mut blk_cr = [0.0f32; 64];

    for by in (0..h).step_by(8) {
        let full_h = by + 8 <= h;
        for bx in (0..w).step_by(8) {
            let full_w = bx + 8 <= w;
            if full_h && full_w {
                for dy in 0..8 {
                    let row_off = ((by + dy) * w + bx) * 4;
                    let dst_row = dy * 8;
                    for dx in 0..8 {
                        let p = row_off + dx * 4;
                        let r = rgba[p] as f32;
                        let g = rgba[p + 1] as f32;
                        let b = rgba[p + 2] as f32;
                        let idx = dst_row + dx;
                        blk_y[idx] = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
                        blk_cb[idx] = -0.168736 * r - 0.331264 * g + 0.5 * b;
                        blk_cr[idx] = 0.5 * r - 0.418688 * g - 0.081312 * b;
                    }
                }
            } else {
                for dy in 0..8 {
                    let sy = (by + dy).min(h - 1);
                    let row_off = sy * w;
                    let dst_row = dy * 8;
                    for dx in 0..8 {
                        let sx = (bx + dx).min(w - 1);
                        let p = (row_off + sx) * 4;
                        let r = rgba[p] as f32;
                        let g = rgba[p + 1] as f32;
                        let b = rgba[p + 2] as f32;
                        let idx = dst_row + dx;
                        blk_y[idx] = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
                        blk_cb[idx] = -0.168736 * r - 0.331264 * g + 0.5 * b;
                        blk_cr[idx] = 0.5 * r - 0.418688 * g - 0.081312 * b;
                    }
                }
            }

            prev_y = encode_block_aan(&mut bw, &mut blk_y, &inv_q_luma, prev_y, &dc_luma, &ac_luma);
            prev_cb = encode_block_aan(&mut bw, &mut blk_cb, &inv_q_chroma, prev_cb, &dc_chroma, &ac_chroma);
            prev_cr = encode_block_aan(&mut bw, &mut blk_cr, &inv_q_chroma, prev_cr, &dc_chroma, &ac_chroma);
        }
    }

    bw.flush();
    out.extend_from_slice(&bw.buf);
    out.extend_from_slice(&[0xFF, 0xD9]);
    Ok(out)
}

fn write_dqt(out: &mut Vec<u8>, id: u8, table_natural: &[u8; 64]) {
    out.extend_from_slice(&[0xFF, 0xDB, 0x00, 67, id]);
    for &zi in &ZIGZAG {
        out.push(table_natural[zi]);
    }
}

fn write_dht(out: &mut Vec<u8>, tc_th: u8, nrcodes: &[u8; 16], values: &[u8]) {
    let len = (2 + 1 + 16 + values.len()) as u16;
    out.extend_from_slice(&[0xFF, 0xC4]);
    out.extend_from_slice(&len.to_be_bytes());
    out.push(tc_th);
    out.extend_from_slice(nrcodes);
    out.extend_from_slice(values);
}

/// Fast Arai-Agui-Nakajima (AAN) 2D 8x8 FDCT + quantization + Huffman encoding.
#[inline]
fn encode_block_aan(
    bw: &mut BitWriter,
    data: &mut [f32; 64],
    inv_quant: &[f32; 64],
    prev_dc: i32,
    dc_huff: &[(u16, u8); 256],
    ac_huff: &[(u16, u8); 256],
) -> i32 {
    // Pass 1: rows
    for r in 0..8 {
        let i = r * 8;
        let tmp0 = data[i] + data[i + 7];
        let tmp7 = data[i] - data[i + 7];
        let tmp1 = data[i + 1] + data[i + 6];
        let tmp6 = data[i + 1] - data[i + 6];
        let tmp2 = data[i + 2] + data[i + 5];
        let tmp5 = data[i + 2] - data[i + 5];
        let tmp3 = data[i + 3] + data[i + 4];
        let tmp4 = data[i + 3] - data[i + 4];

        let tmp10 = tmp0 + tmp3;
        let tmp13 = tmp0 - tmp3;
        let tmp11 = tmp1 + tmp2;
        let tmp12 = tmp1 - tmp2;

        data[i] = tmp10 + tmp11;
        data[i + 4] = tmp10 - tmp11;

        let z1 = (tmp12 + tmp13) * 0.707106781;
        data[i + 2] = tmp13 + z1;
        data[i + 6] = tmp13 - z1;

        let tmp10 = tmp4 + tmp5;
        let tmp11 = tmp5 + tmp6;
        let tmp12 = tmp6 + tmp7;

        let z5 = (tmp10 - tmp12) * 0.382683433;
        let z2 = 0.541196100 * tmp10 + z5;
        let z4 = 1.306562965 * tmp12 + z5;
        let z3 = tmp11 * 0.707106781;

        let z11 = tmp7 + z3;
        let z13 = tmp7 - z3;

        data[i + 5] = z13 + z2;
        data[i + 3] = z13 - z2;
        data[i + 1] = z11 + z4;
        data[i + 7] = z11 - z4;
    }

    // Pass 2: columns
    for c in 0..8 {
        let tmp0 = data[c] + data[56 + c];
        let tmp7 = data[c] - data[56 + c];
        let tmp1 = data[8 + c] + data[48 + c];
        let tmp6 = data[8 + c] - data[48 + c];
        let tmp2 = data[16 + c] + data[40 + c];
        let tmp5 = data[16 + c] - data[40 + c];
        let tmp3 = data[24 + c] + data[32 + c];
        let tmp4 = data[24 + c] - data[32 + c];

        let tmp10 = tmp0 + tmp3;
        let tmp13 = tmp0 - tmp3;
        let tmp11 = tmp1 + tmp2;
        let tmp12 = tmp1 - tmp2;

        data[c] = tmp10 + tmp11;
        data[32 + c] = tmp10 - tmp11;

        let z1 = (tmp12 + tmp13) * 0.707106781;
        data[16 + c] = tmp13 + z1;
        data[48 + c] = tmp13 - z1;

        let tmp10 = tmp4 + tmp5;
        let tmp11 = tmp5 + tmp6;
        let tmp12 = tmp6 + tmp7;

        let z5 = (tmp10 - tmp12) * 0.382683433;
        let z2 = 0.541196100 * tmp10 + z5;
        let z4 = 1.306562965 * tmp12 + z5;
        let z3 = tmp11 * 0.707106781;

        let z11 = tmp7 + z3;
        let z13 = tmp7 - z3;

        data[40 + c] = z13 + z2;
        data[24 + c] = z13 - z2;
        data[8 + c] = z11 + z4;
        data[56 + c] = z11 - z4;
    }

    // DC coefficient
    let dc = (data[0] * inv_quant[0]).round() as i32;
    let diff = dc - prev_dc;
    let (cat, bits) = encode_category(diff);
    let (hcode, hlen) = dc_huff[cat as usize];
    bw.write_bits(hcode, hlen);
    if cat > 0 {
        bw.write_bits(bits, cat);
    }

    // AC coefficients in zigzag order
    let mut zero_run = 0u8;
    for i in 1..64 {
        let nat = ZIGZAG[i];
        let val = (data[nat] * inv_quant[nat]).round() as i32;
        if val == 0 {
            zero_run += 1;
        } else {
            while zero_run >= 16 {
                let (zc, zl) = ac_huff[0xF0];
                bw.write_bits(zc, zl);
                zero_run -= 16;
            }
            let (cat, bits) = encode_category(val);
            let sym = (zero_run << 4) | cat;
            let (hc, hl) = ac_huff[sym as usize];
            bw.write_bits(hc, hl);
            bw.write_bits(bits, cat);
            zero_run = 0;
        }
    }
    if zero_run > 0 {
        let (eob_c, eob_l) = ac_huff[0x00];
        bw.write_bits(eob_c, eob_l);
    }

    dc
}

#[inline(always)]
fn encode_category(val: i32) -> (u8, u16) {
    if val == 0 {
        return (0, 0);
    }
    let abs_v = val.unsigned_abs();
    let cat = (32 - abs_v.leading_zeros()) as u8;
    let bits = if val > 0 {
        abs_v as u16
    } else {
        ((1u32 << cat) - 1 - abs_v) as u16
    };
    (cat, bits)
}

// ============================================================================
// EXIF APP1 BUILDER (IFD0 + ExifIFD with RATIONAL ExposureTime, FNumber, ISO)
// ============================================================================

enum IfdValue {
    Ascii(Vec<u8>),
    Short(u16),
    Long(u32),
    Rational(u32, u32),
    Undefined(Vec<u8>),
}

impl IfdValue {
    fn field_type(&self) -> u16 {
        match self {
            IfdValue::Ascii(_) => 2,
            IfdValue::Short(_) => 3,
            IfdValue::Long(_) => 4,
            IfdValue::Rational(_, _) => 5,
            IfdValue::Undefined(_) => 7,
        }
    }

    fn count(&self) -> u32 {
        match self {
            IfdValue::Ascii(b) => b.len() as u32,
            IfdValue::Short(_) => 1,
            IfdValue::Long(_) => 1,
            IfdValue::Rational(_, _) => 1,
            IfdValue::Undefined(b) => b.len() as u32,
        }
    }

    fn byte_len(&self) -> u32 {
        match self {
            IfdValue::Ascii(b) => b.len() as u32,
            IfdValue::Short(_) => 2,
            IfdValue::Long(_) => 4,
            IfdValue::Rational(_, _) => 8,
            IfdValue::Undefined(b) => b.len() as u32,
        }
    }

    fn write_inline_or_data(&self, inline_out: &mut [u8; 4], data_out: &mut Vec<u8>) {
        match self {
            IfdValue::Ascii(b) | IfdValue::Undefined(b) => {
                if b.len() <= 4 {
                    inline_out[..b.len()].copy_from_slice(b);
                } else {
                    data_out.extend_from_slice(b);
                }
            }
            IfdValue::Short(v) => {
                inline_out[0..2].copy_from_slice(&v.to_le_bytes());
            }
            IfdValue::Long(v) => {
                inline_out.copy_from_slice(&v.to_le_bytes());
            }
            IfdValue::Rational(num, den) => {
                data_out.extend_from_slice(&num.to_le_bytes());
                data_out.extend_from_slice(&den.to_le_bytes());
            }
        }
    }
}

/// Parse a positive decimal or `num/den` string into an EXIF RATIONAL `(u32, u32)`.
fn parse_rational(raw: &str) -> Option<(u32, u32)> {
    let s = raw.trim();
    if let Some((n, d)) = s.split_once('/') {
        let num = n.trim().parse::<u32>().ok()?;
        let den = d.trim().parse::<u32>().ok()?;
        if den > 0 {
            return Some((num, den));
        }
        return None;
    }
    let val = s.parse::<f64>().ok()?;
    if !val.is_finite() || val <= 0.0 {
        return None;
    }
    if val < 1.0 {
        // Express shutter speeds cleanly as 1 / N when close to an integer reciprocal
        let recip = (1.0 / val).round();
        if recip >= 1.0 && recip <= 1_000_000.0 && ((1.0 / recip - val).abs() / val) < 1e-3 {
            return Some((1, recip as u32));
        }
        let den = 1_000_000u32;
        let num = (val * den as f64).round().max(1.0) as u32;
        let g = gcd(num, den);
        Some((num / g, den / g))
    } else {
        let den = 1000u32;
        let num = (val * den as f64).round().min(u32::MAX as f64) as u32;
        let g = gcd(num, den);
        Some((num / g, den / g))
    }
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = b;
        b = a % b;
        a = t;
    }
    a.max(1)
}

fn build_exif_app1(meta: &ImageMetadata) -> Vec<u8> {
    let mut ifd0: Vec<(u16, IfdValue)> = Vec::new();
    let mut exif_ifd: Vec<(u16, IfdValue)> = Vec::new();

    if let Some(v) = meta.get("ImageDescription") {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        ifd0.push((0x010E, IfdValue::Ascii(b)));
    }
    if let Some(v) = meta.get("Make") {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        ifd0.push((0x010F, IfdValue::Ascii(b)));
    }
    if let Some(v) = meta.get("Model") {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        ifd0.push((0x0110, IfdValue::Ascii(b)));
    }
    let orientation: u16 = meta
        .get("Orientation")
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|&o| (1..=8).contains(&o))
        .unwrap_or(1);
    ifd0.push((0x0112, IfdValue::Short(orientation)));

    if let Some(v) = meta.get("Software") {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        ifd0.push((0x0131, IfdValue::Ascii(b)));
    }
    if let Some(v) = meta.get("DateTime") {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        ifd0.push((0x0132, IfdValue::Ascii(b)));
    }

    // ExifIFD genuine capture fields
    if let Some(v) = meta.get("ExposureTime").and_then(parse_rational) {
        exif_ifd.push((0x829A, IfdValue::Rational(v.0, v.1)));
    }
    if let Some(v) = meta.get("FNumber").and_then(parse_rational) {
        exif_ifd.push((0x829D, IfdValue::Rational(v.0, v.1)));
    }
    if let Some(iso) = meta
        .get("ISOSpeedRatings")
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|&v| v > 0 && v <= 65535)
    {
        exif_ifd.push((0x8827, IfdValue::Short(iso as u16)));
    }
    if let Some(v) = meta.get("DateTimeOriginal").or_else(|| meta.get("DateTime")) {
        let mut b = v.as_bytes().to_vec();
        b.push(0);
        exif_ifd.push((0x9003, IfdValue::Ascii(b)));
    }
    if let Some(v) = meta.get("FocalLength").and_then(parse_rational) {
        exif_ifd.push((0x920A, IfdValue::Rational(v.0, v.1)));
    }
    // Store processing profile separately in Exif UserComment (0x9286)
    if let Some(v) = meta.get("ProcessingProfile") {
        let mut b = Vec::with_capacity(8 + v.len());
        b.extend_from_slice(b"ASCII\0\0\0");
        b.extend_from_slice(v.as_bytes());
        exif_ifd.push((0x9286, IfdValue::Undefined(b)));
    }

    let has_exif_ifd = !exif_ifd.is_empty();
    if has_exif_ifd {
        exif_ifd.push((0x9000, IfdValue::Undefined(b"0232".to_vec())));
        exif_ifd.sort_by_key(|(tag, _)| *tag);
        // Reserve placeholder for 0x8769 ExifIFDPointer in IFD0
        ifd0.push((0x8769, IfdValue::Long(0)));
    }
    ifd0.sort_by_key(|(tag, _)| *tag);

    let ifd0_table_size = 2 + 12 * ifd0.len() + 4;
    let mut ifd0_data_offset = (8 + ifd0_table_size) as u32;
    let mut ifd0_data = Vec::new();

    // Pre-calculate IFD0 extra data length so we know exact ExifIFD offset
    let mut ifd0_extra_len = 0u32;
    for (_, val) in &ifd0 {
        if val.byte_len() > 4 {
            ifd0_extra_len += val.byte_len();
        }
    }
    let exif_ifd_offset = ifd0_data_offset + ifd0_extra_len;

    // Patch 0x8769 pointer now that exact offset is known
    if has_exif_ifd {
        for (tag, val) in &mut ifd0 {
            if *tag == 0x8769 {
                *val = IfdValue::Long(exif_ifd_offset);
            }
        }
    }

    let mut tiff = Vec::new();
    tiff.extend_from_slice(&[b'I', b'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00]);
    write_ifd(&mut tiff, &ifd0, &mut ifd0_data_offset, &mut ifd0_data);
    tiff.extend_from_slice(&ifd0_data);

    if has_exif_ifd {
        let exif_table_size = 2 + 12 * exif_ifd.len() + 4;
        let mut exif_data_offset = exif_ifd_offset + exif_table_size as u32;
        let mut exif_data = Vec::new();
        write_ifd(&mut tiff, &exif_ifd, &mut exif_data_offset, &mut exif_data);
        tiff.extend_from_slice(&exif_data);
    }

    let payload_len = 6 + tiff.len();
    if payload_len + 2 > 65535 {
        return Vec::new();
    }
    let mut app1 = Vec::with_capacity(payload_len + 4);
    app1.extend_from_slice(&[0xFF, 0xE1]);
    app1.extend_from_slice(&((payload_len + 2) as u16).to_be_bytes());
    app1.extend_from_slice(b"Exif\0\0");
    app1.extend_from_slice(&tiff);
    app1
}

fn write_ifd(
    tiff: &mut Vec<u8>,
    entries: &[(u16, IfdValue)],
    data_offset: &mut u32,
    data_area: &mut Vec<u8>,
) {
    tiff.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    for (tag, val) in entries {
        tiff.extend_from_slice(&tag.to_le_bytes());
        tiff.extend_from_slice(&val.field_type().to_le_bytes());
        tiff.extend_from_slice(&val.count().to_le_bytes());

        let mut inline = [0u8; 4];
        if val.byte_len() <= 4 {
            val.write_inline_or_data(&mut inline, data_area);
            tiff.extend_from_slice(&inline);
        } else {
            tiff.extend_from_slice(&data_offset.to_le_bytes());
            let before = data_area.len();
            val.write_inline_or_data(&mut inline, data_area);
            *data_offset += (data_area.len() - before) as u32;
        }
    }
    tiff.extend_from_slice(&0u32.to_le_bytes()); // Next IFD = 0
}
