use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use chardetng::EncodingDetector;
use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE, UTF_8};
use uuid::Uuid;

use crate::domain::core::error::GridResult;

/// 裁剪定长采样缓冲末尾可能被劈断的 UTF-8 多字节字符，避免误判合法 UTF-8 文件为非 UTF-8
pub(super) fn trim_incomplete_utf8_tail(buf: &[u8]) -> &[u8] {
    if buf.is_empty() {
        return buf;
    }
    let check_len = buf.len().min(4);
    let start = buf.len() - check_len;
    for i in (start..buf.len()).rev() {
        let b = buf[i];
        if b & 0x80 == 0 {
            // ASCII 字节，说明此处及之前一定完整
            return buf;
        }
        if b & 0xC0 == 0xC0 {
            // 多字节起始字节：计算该字符期望总字节数
            let expected = if b & 0xF8 == 0xF0 {
                4
            } else if b & 0xF0 == 0xE0 {
                3
            } else if b & 0xE0 == 0xC0 {
                2
            } else {
                1
            };
            let actual = buf.len() - i;
            return if actual < expected { &buf[..i] } else { buf };
        }
    }
    buf
}

pub(super) fn read_sample_bytes(path: &Path, max_bytes: usize) -> GridResult<Vec<u8>> {
    let mut file = File::open(path)?;
    let mut buf = vec![0u8; max_bytes];
    let mut total = 0usize;
    while total < max_bytes {
        let n = file.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

pub fn detect_encoding_and_delim(path: &Path) -> GridResult<(String, String)> {
    let buf = read_sample_bytes(path, 64 * 1024)?;

    let (enc_name, sample_text) = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let valid_slice = trim_incomplete_utf8_tail(&buf[3..]);
        (
            "utf8-bom".to_string(),
            String::from_utf8_lossy(valid_slice).into_owned(),
        )
    } else if buf.starts_with(&[0xFF, 0xFE]) {
        let slice = &buf[2..buf.len() - ((buf.len() - 2) % 2)];
        let (cow, _, _) = UTF_16LE.decode(slice);
        ("utf16le".to_string(), cow.into_owned())
    } else if buf.starts_with(&[0xFE, 0xFF]) {
        let slice = &buf[2..buf.len() - ((buf.len() - 2) % 2)];
        let (cow, _, _) = UTF_16BE.decode(slice);
        ("utf16be".to_string(), cow.into_owned())
    } else if std::str::from_utf8(trim_incomplete_utf8_tail(&buf)).is_ok() {
        let valid_slice = trim_incomplete_utf8_tail(&buf);
        (
            "utf8".to_string(),
            String::from_utf8_lossy(valid_slice).into_owned(),
        )
    } else {
        let mut detector = EncodingDetector::new();
        detector.feed(&buf, buf.len() < 64 * 1024);
        let enc = detector.guess(None, true);
        let name = if enc == GB18030 {
            "gb18030".to_string()
        } else if enc == UTF_8 {
            "utf8".to_string()
        } else {
            // 保留 chardetng 真实探测编码标签（如 windows-1252 / big5 / shift_jis 等），不再一刀切写死 gb18030
            enc.name().to_ascii_lowercase()
        };
        let (cow, _, _) = enc.decode(&buf);
        (name, cow.into_owned())
    };

    let delim = sniff_delimiter(&sample_text, path);
    Ok((enc_name, delim))
}

fn sniff_delimiter(sample: &str, path: &Path) -> String {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("tsv"))
    {
        return "\t".to_string();
    }

    let lines: Vec<&str> = sample
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(20)
        .collect();
    if lines.is_empty() {
        return ",".to_string();
    }

    let candidates = [',', '\t', ';', '|'];
    let mut best_delim = ',';
    let mut best_score: f64 = -1.0;

    for &cand in &candidates {
        let counts: Vec<usize> = lines.iter().map(|l| count_unquoted(l, cand)).collect();
        let mean = counts.iter().sum::<usize>() as f64 / counts.len() as f64;
        if mean < 0.5 {
            continue;
        }
        let variance = counts
            .iter()
            .map(|&c| {
                let d = c as f64 - mean;
                d * d
            })
            .sum::<f64>()
            / counts.len() as f64;
        let score = mean / (1.0 + variance);
        if score > best_score {
            best_score = score;
            best_delim = cand;
        }
    }

    best_delim.to_string()
}

fn count_unquoted(line: &str, delim: char) -> usize {
    let mut in_quote = false;
    let mut count = 0usize;
    for ch in line.chars() {
        if ch == '"' {
            in_quote = !in_quote;
        } else if ch == delim && !in_quote {
            count += 1;
        }
    }
    count
}

pub(super) fn resolve_encoding(name: &str) -> &'static Encoding {
    let lower = name.trim().to_ascii_lowercase();
    match lower.as_str() {
        "gbk" | "gb2312" | "gb18030" => GB18030,
        "utf16le" | "utf-16le" => UTF_16LE,
        "utf16be" | "utf-16be" => UTF_16BE,
        "utf8" | "utf-8" | "utf8-bom" | "utf-8-bom" => UTF_8,
        other => Encoding::for_label(other.as_bytes()).unwrap_or(UTF_8),
    }
}

/// 恒定低内存流式转码为临时 UTF-8 文件（循环填满 BOM 前缀杜绝短读漏剥 BOM，过滤 NUL 脏字节并上报解码替换告警）
pub(super) fn transcode_to_temp_utf8(
    src: &Path,
    encoding_name: &str,
    temp_dir: &Path,
) -> GridResult<(PathBuf, bool)> {
    let enc = resolve_encoding(encoding_name);
    let temp_path = temp_dir.join(format!("transcode_{}.csv", Uuid::new_v4().simple()));

    let mut reader = BufReader::with_capacity(1024 * 1024, File::open(src)?);
    let mut writer = BufWriter::with_capacity(1024 * 1024, File::create(&temp_path)?);
    let mut decoder = enc.new_decoder();

    let mut in_buf = vec![0u8; 512 * 1024];
    let mut out_buf = vec![0u8; 2 * 1024 * 1024];
    let mut clean_buf = Vec::with_capacity(2 * 1024 * 1024);
    let mut had_any_errors = false;

    // 显式循环读取前 3 字节判断 BOM，彻底消除单次 read() 短读导致漏剥 BOM 的隐患
    let mut header_buf = [0u8; 3];
    let mut header_len = 0usize;
    while header_len < 3 {
        let n = reader.read(&mut header_buf[header_len..])?;
        if n == 0 {
            break;
        }
        header_len += n;
    }
    let bom_skip = if header_len >= 3 && header_buf == [0xEF, 0xBB, 0xBF] {
        3
    } else if header_len >= 2
        && (header_buf[..2] == [0xFF, 0xFE] || header_buf[..2] == [0xFE, 0xFF])
    {
        2
    } else {
        0
    };

    let mut decode_slice = |slice: &[u8], eof: bool| -> GridResult<()> {
        let mut consumed = 0usize;
        loop {
            let (result, read, written, had_err) =
                decoder.decode_to_utf8(&slice[consumed..], &mut out_buf, eof);
            if had_err {
                had_any_errors = true;
            }
            if written > 0 {
                let chunk = &out_buf[..written];
                if chunk.contains(&0u8) {
                    clean_buf.clear();
                    clean_buf.extend(chunk.iter().copied().filter(|&b| b != 0u8));
                    writer.write_all(&clean_buf)?;
                } else {
                    writer.write_all(chunk)?;
                }
            }
            consumed += read;
            match result {
                encoding_rs::CoderResult::InputEmpty => break,
                encoding_rs::CoderResult::OutputFull => continue,
            }
        }
        Ok(())
    };

    if header_len > bom_skip {
        decode_slice(&header_buf[bom_skip..header_len], false)?;
    }

    loop {
        let n = reader.read(&mut in_buf)?;
        let eof = n == 0;
        decode_slice(&in_buf[..n], eof)?;
        if eof {
            break;
        }
    }

    writer.flush()?;
    Ok((temp_path, had_any_errors))
}
