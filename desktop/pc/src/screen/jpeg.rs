//! Packs a picture for sending, with Windows' own JPEG packer. It needs no other library and no other licence.

use std::{ptr::null, time::Duration};

use windows::{
    Win32::{
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, IWICImagingFactory,
            WICBitmapEncoderNoCache, WICJpegYCrCbSubsampling444,
        },
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, CoCreateInstance, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
                StructuredStorage::PROPBAG2,
            },
            Variant::VARIANT,
        },
        UI::Shell::SHCreateMemStream,
    },
    core::{Error, PWSTR, Result, w},
};

use crate::{pictures::Picture, shell::with_com};

/// Of 1. A text reader found nearly as many small words again as without any loss.
const QUALITY: f32 = 0.85;

/// Nothing if Windows cannot do it.
pub fn jpeg(picture: Picture) -> Option<Vec<u8>> {
    with_com(Duration::from_secs(5), move || pack(&picture).ok()).flatten()
}

fn pack(picture: &Picture) -> Result<Vec<u8>> {
    // SAFETY: all objects free themselves, and all sizes belong to the memory that they describe.
    unsafe {
        let windows: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let file = SHCreateMemStream(None).ok_or_else(Error::empty)?;
        let encoder = windows.CreateEncoder(&GUID_ContainerFormatJpeg, null())?;
        encoder.Initialize(&file, WICBitmapEncoderNoCache)?;
        let (mut frame, mut options) = (None, None);
        encoder.CreateNewFrame(&raw mut frame, &raw mut options)?;
        let (frame, options) = (frame.ok_or_else(Error::empty)?, options.ok_or_else(Error::empty)?);
        // Windows would halve the colours otherwise, and small red or blue letters get blurred.
        #[expect(clippy::cast_possible_truncation, reason = "it is 3")]
        let full_colours = WICJpegYCrCbSubsampling444.0 as u8;
        for (name, value) in
            [(w!("ImageQuality"), VARIANT::from(QUALITY)), (w!("JpegYCrCbSubsampling"), VARIANT::from(full_colours))]
        {
            let option = PROPBAG2 { pstrName: PWSTR(name.as_ptr().cast_mut()), ..Default::default() };
            options.Write(1, &raw const option, &raw const value)?;
        }
        frame.Initialize(&options)?;
        frame.SetSize(picture.width, picture.height)?;
        frame.SetResolution(96.0, 96.0)?;
        let mut form = GUID_WICPixelFormat24bppBGR;
        frame.SetPixelFormat(&raw mut form)?;
        if form != GUID_WICPixelFormat24bppBGR {
            // Windows says which form it wants instead. JPEG has always taken this one.
            return Err(Error::empty());
        }
        frame.WritePixels(picture.height, picture.width * 3, &picture.bgr())?;
        frame.Commit()?;
        encoder.Commit()?;

        let mut about = STATSTG::default();
        file.Stat(&raw mut about, STATFLAG_NONAME)?;
        let mut data = vec![0; usize::try_from(about.cbSize).unwrap_or(0)];
        let (size, mut read) = (u32::try_from(data.len()).unwrap_or(0), 0);
        file.Seek(0, STREAM_SEEK_SET, None)?;
        file.Read(data.as_mut_ptr().cast(), size, Some(&raw mut read)).ok()?;
        if read == size && size > 0 { Ok(data) } else { Err(Error::empty()) }
    }
}
