// Системная громкость Windows (устройство вывода по умолчанию) через Core Audio API (IAudioEndpointVolume).
// Без сторонних программ: небольшой C#-класс компилируется в PowerShell через Add-Type.
// Это не громкость голоса помощника — та регулируется отдельно (set_voice_volume).
const { runPs } = require('./winctl');

const SCRIPT = `
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p); int GetChannelCount(out uint c);
  int SetMasterVolumeLevel(float l, ref Guid g);
  int SetMasterVolumeLevelScalar(float l, ref Guid g);
  int GetMasterVolumeLevel(out float l);
  int GetMasterVolumeLevelScalar(out float l);
  int SetChannelVolumeLevel(uint n, float l, ref Guid g); int SetChannelVolumeLevelScalar(uint n, float l, ref Guid g);
  int GetChannelVolumeLevel(uint n, out float l); int GetChannelVolumeLevelScalar(uint n, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int EnumAudioEndpoints(int f, int s, out IntPtr d); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
public static class VaSysVolume {
  static IAudioEndpointVolume Ep() {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    Guid iid = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static float Get() { float v; Marshal.ThrowExceptionForHR(Ep().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void Set(float v) { Guid g = Guid.Empty; Marshal.ThrowExceptionForHR(Ep().SetMasterVolumeLevelScalar(v, ref g)); }
  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(Ep().GetMute(out m)); return m; }
  public static void SetMute(bool m) { Guid g = Guid.Empty; Marshal.ThrowExceptionForHR(Ep().SetMute(m, ref g)); }
}
'@ -ErrorAction Stop
  $before = [int][Math]::Round([VaSysVolume]::Get() * 100)
  $mutedBefore = [VaSysVolume]::GetMute()
  if ($A.volume -ne $null) {
    $v = [Math]::Max(0, [Math]::Min(100, [int]$A.volume))
    [VaSysVolume]::Set($v / 100.0)
    if ($v -gt 0 -and $mutedBefore) { [VaSysVolume]::SetMute($false) }
  }
  if ($A.mute -ne $null) { [VaSysVolume]::SetMute([bool]$A.mute) }
  Out-Json @{ ok = $true; before = $before; volume = [int][Math]::Round([VaSysVolume]::Get() * 100); mutedBefore = $mutedBefore; muted = [VaSysVolume]::GetMute() }
} catch {
  Out-Json @{ ok = $false; error = $_.Exception.Message }
}
`;

// { volume?: 0..100, mute?: bool } → { before, volume, muted, mutedBefore }
async function run(args = {}) {
  const r = await runPs(SCRIPT, args, 25000);
  if (!r || !r.ok) throw new Error('Не удалось изменить громкость Windows' + (r && r.error ? ': ' + r.error : '.'));
  return r;
}

const get = () => run({});

// Изменение: абсолютное (volume) или относительное (delta), и/или mute.
async function change({ volume, delta, mute } = {}) {
  const args = {};
  if (typeof volume === 'number') args.volume = Math.round(volume);
  else if (typeof delta === 'number' && delta) {
    const cur = await get();
    args.volume = Math.max(0, Math.min(100, cur.volume + Math.round(delta)));
  }
  if (typeof mute === 'boolean') args.mute = mute;
  return run(args);
}

module.exports = { get, change };
