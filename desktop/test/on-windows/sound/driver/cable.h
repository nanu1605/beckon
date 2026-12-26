// One line: what is played into the loudspeaker of a device comes out of the microphone of the same device.
//
// Both sides run on the clock of Windows for sound. So every frame has a number, which says when it is played, and the
// microphone records it exactly DELAY later. This does not depend on which side was opened first, nor on how late Windows
// calls the driver.
#pragma once

#pragma code_seg() // it runs where nothing may wait for memory from the disk

class Cable
{
public:
    static constexpr ULONG RATE = 48000;
    // 20 ms. The loudspeaker hands on a packet of 10 ms when its time is over, and Windows can be late with that.
    static constexpr ULONG DELAY = RATE / 50;

    void Init() { KeInitializeSpinLock(&m_Lock); }

    // The number of the frame that is played at this time.
    static ULONGLONG FrameAt(LARGE_INTEGER Counter, LARGE_INTEGER ASecond)
    {
        ULONGLONG Seconds = Counter.QuadPart / ASecond.QuadPart;
        ULONGLONG Rest = Counter.QuadPart % ASecond.QuadPart;
        return Seconds * RATE + Rest * RATE / ASecond.QuadPart;
    }

    // Takes what the loudspeaker has played. A frame has two channels of 16 bits.
    void Play(ULONGLONG First, const ULONG *Frames, ULONG Count)
    {
        KIRQL Irql;
        KeAcquireSpinLock(&m_Lock, &Irql);
        // Where nobody has played anything there is silence, and not what was there a round earlier.
        for (ULONGLONG n = max(m_End, First - LENGTH); n < First; ++n) m_Frames[n % LENGTH] = 0;
        for (ULONG i = 0; i < Count; ++i) m_Frames[(First + i) % LENGTH] = Frames[i];
        m_End = max(m_End, First + Count);
        KeReleaseSpinLock(&m_Lock, Irql);
    }

    // Gives the microphone what was played before. A frame has two channels of 32 bits.
    void Record(ULONGLONG First, ULONG *Samples, ULONG Count)
    {
        KIRQL Irql;
        KeAcquireSpinLock(&m_Lock, &Irql);
        for (ULONGLONG n = First - DELAY; n < First - DELAY + Count; ++n)
        {
            ULONG Frame = n < m_End && n + LENGTH >= m_End ? m_Frames[n % LENGTH] : 0;
            *Samples++ = Frame << 16;
            *Samples++ = Frame & 0xffff0000;
        }
        KeReleaseSpinLock(&m_Lock, Irql);
    }

private:
    static constexpr ULONG LENGTH = 1 << 15; // two thirds of a second

    KSPIN_LOCK m_Lock;
    ULONGLONG m_End; // the number after the last frame that was played
    ULONG m_Frames[LENGTH];
};
