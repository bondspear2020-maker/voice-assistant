// Туннель: «Разархивировать» — содержимое архива кладётся прямо в папку, где он лежит; «Заархивировать» — выбранное в один архив.
// Раскрываем сначала во временную папку рядом: битый архив ничего не портит, а о замене файлов спрашиваем до неё.
const { sq, pq } = require('./terminal');
const EXT = /\.(zip|jar|tar|tgz|tbz2?|txz|tar\.(gz|bz2|xz|zst)|7z|rar)$/i;
const isArchive = (n) => EXT.test(String(n));
const kindOf = (n) => (/\.(zip|jar)$/i.test(n) ? 'zip' : /\.(7z|rar)$/i.test(n) ? '7z' : 'tar');

const shHead = (dir) => `[ -n "$LANG$LC_ALL" ] || export LANG=C.UTF-8
cd ${sq(dir)} || exit 1
t=$(mktemp -d ./.unpack-XXXXXX) || exit 1
trap 'chmod -R u+w "$t" 2>/dev/null; rm -rf "$t"' EXIT; trap 'exit 130' INT TERM HUP
`;
function shUnpack(dir, name, overwrite) {
  const f = sq('./' + name); const k = kindOf(name);
  const run = k === 'tar' ? `tar -xf ${f} -C "$t/x" --no-same-owner </dev/null`
    : k === 'zip' ? `if command -v unzip >/dev/null 2>&1; then unzip -q -o -P '' ${f} -d "$t/x" </dev/null; c=$?; [ $c -le 1 ]; elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -e ${f} "$t/x"; else echo 'Нет программы unzip. Установите: sudo apt install unzip'; false; fi`
      : `if command -v 7z >/dev/null 2>&1; then 7z x -y -p- -bso0 -bsp0 -o"$t/x" ${f} </dev/null; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -xf ${f} -C "$t/x" </dev/null; else echo 'Нет программы для 7z и rar. Установите: sudo apt install 7zip'; false; fi`;
  return shHead(dir) + `mkdir "$t/x" || exit 1
{ ${run}; } || exit 1
[ "$(ls -A "$t/x" | wc -l)" -gt 1 ] && rm -rf "$t/x/__MACOSX"
[ -n "$(ls -A "$t/x")" ] || { echo 'Архив пуст.'; exit 1; }
(cd "$t/x" && find . ! -type d) | while IFS= read -r p; do if [ -e "$p" ] || [ -L "$p" ]; then printf '%s\\n' "\${p#./}"; fi; done > "$t/same"
${overwrite ? '' : `if [ -s "$t/same" ]; then printf '\\001CF'; wc -l < "$t/same"; head -n 4 "$t/same"; printf '\\001'; exit 0; fi`}
ls -A "$t/x" > "$t/top"
while IFS= read -r p; do
  if [ -e "./$p" ] || [ -L "./$p" ]; then cp -a --remove-destination "$t/x/$p" ./ || exit 1; else mv "$t/x/$p" "./$p" || exit 1; fi
done < "$t/top"
printf '\\001OK'; head -n 100 "$t/top"; printf '\\001'`;
}
function shPack(dir, names, out) {
  const l = names.map((n) => sq('./' + n)).join(' '); const zip = kindOf(out) === 'zip';
  const run = zip ? `if command -v zip >/dev/null 2>&1; then zip -q -r -y "$t/a.zip" ${l} </dev/null; elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -c "$t/a.zip" ${l}; else echo 'Нет программы zip. Установите: sudo apt install zip'; false; fi` : `tar -caf "$t/"${sq('a' + EXT.exec(out)[0].toLowerCase())} ${l}`;
  return shHead(dir) + `if [ -e ${sq('./' + out)} ] || [ -L ${sq('./' + out)} ]; then printf '\\001EX\\001'; exit 0; fi
{ ${run}; } || exit 1
mv "$t"/a.* ${sq('./' + out)} || exit 1
printf '\\001OK%s\\001' ${sq(out)}`;
}

const psWrap = (dir, body) => `$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$t=$null;$z=$null;$code=0
function W($k,$v){[Console]::Out.Write([char]1+$k+($v -join "\`n")+[char]1)}
function J($a,$b){[IO.Path]::Combine($a,$b)}
try{
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$d=(Get-Item -LiteralPath ${pq(dir)} -Force).FullName
$t=J $d ('.unpack-'+[guid]::NewGuid().ToString('N').Substring(0,8));$x=J $t 'x'
[void][IO.Directory]::CreateDirectory($x)
${body}
}catch{$e=$_.Exception;while($e.InnerException){$e=$e.InnerException};[Console]::Out.WriteLine($e.Message);$code=1}
finally{if($z){$z.Dispose()};if($t){Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction SilentlyContinue}}
exit $code`;
const psTar = (args, bad) => `$ErrorActionPreference='Continue';tar.exe ${args};if($LASTEXITCODE){throw '${bad}'};$ErrorActionPreference='Stop'`;
function psUnpack(dir, name, overwrite) {
  return psWrap(dir, `$f=J $d ${pq(name)}
${kindOf(name) === 'zip' ? '[IO.Compression.ZipFile]::ExtractToDirectory($f,$x)' : psTar('-xf $f -C $x', 'Архив повреждён или не поддерживается.')}
$m=J $x '__MACOSX';if([IO.Directory]::Exists($m)){[IO.Directory]::Delete($m,$true)}
$n=$x.Length+1
$fs=@([IO.Directory]::GetFiles($x,'*','AllDirectories')|%{$_.Substring($n)})
$ds=@([IO.Directory]::GetDirectories($x,'*','AllDirectories')|%{$_.Substring($n)})
if(!$fs.Count -and !$ds.Count){throw 'Архив пуст.'}
$c=@($fs|?{[IO.File]::Exists((J $d $_))})
if($c.Count -and ${overwrite ? '$false' : '$true'}){W 'CF' (@($c.Count)+@($c|select -First 4))}
else{
foreach($i in $ds){[void][IO.Directory]::CreateDirectory((J $d $i))}
foreach($i in $fs){$b=J $d $i;if([IO.File]::Exists($b)){[IO.File]::Delete($b)};[IO.File]::Move((J $x $i),$b)}
W 'OK' @(@($ds+$fs)|?{$_ -notmatch '[\\\\/]'}|select -First 100)}`);
}
function psPack(dir, names, out) {
  const zip = kindOf(out) === 'zip'; const l = names.map(pq).join(',');
  return psWrap(dir, `$o=J $d ${pq(out)}
if(Test-Path -LiteralPath $o){W 'EX' ''}else{
$a=J $t ${pq('a' + EXT.exec(out)[0].toLowerCase())}
${zip ? `function Add($p,$n){
if([IO.Directory]::Exists($p)){$c=@([IO.Directory]::GetFileSystemEntries($p));if(!$c.Count){[void]$z.CreateEntry("$n/")}
foreach($q in $c){if(!([IO.File]::GetAttributes($q) -band [IO.FileAttributes]::ReparsePoint)){Add $q ($n+'/'+[IO.Path]::GetFileName($q))}}}
else{[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,$p,$n)}}
$z=[IO.Compression.ZipFile]::Open($a,'Create')
foreach($i in @(${l})){Add (J $d $i) $i}
$z.Dispose();$z=$null` : `$l=@(${l})|%{'./'+$_}\n` + psTar('-caf $a -C $d $l', 'Не удалось создать архив.')}
[IO.File]::Move($a,$o)
W 'OK' ${pq(out)}}`);
}

const VERB = { un: 'распаковать', pack: 'создать' };
async function go(term, device, script, verb, name) {
  // у Windows OpenSSH команда не длиннее 8191 знака, а сценарий уходит в ней целиком
  if (device && device.os === 'windows' && script.length * 8 / 3 > 7900) throw new Error('Выбрано слишком много файлов сразу. Сложите их в одну папку и заархивируйте её.');
  let out = ''; term.stopped = false;
  const r = await term.raw(device, script, (t) => { out = (out + t).slice(-20000); });
  if (term.stopped) throw new Error('Отменено.');
  const m = /\x01(OK|CF|EX)([^\x01]*)\x01/.exec(out); if (m && !r.code) return { key: m[1], list: m[2].split('\n').map((x) => x.replace(/\r/g, '')).filter((x) => x.trim()) };
  if (/password|encrypted|парол/i.test(out)) throw new Error('Архив закрыт паролем. Откройте его в окне терминала.');
  if (/No space left|not enough space|недостаточно места/i.test(out)) throw new Error('На диске не хватает места.');
  const line = out.split('\n').map((x) => x.trim()).filter(Boolean).slice(-2).join(' ');
  throw new Error(`Не удалось ${VERB[verb]} «${name}»${line ? ': ' + line.slice(0, 300) : ''}`);
}
// → { names } — что появилось в папке, или { conflicts, count } — эти файлы уже есть, нужно согласие на замену
async function unpack(term, device, win, dir, name, overwrite) {
  if (!isArchive(name)) throw new Error(`«${name}» — не архив.`);
  const r = await go(term, device, (win ? psUnpack : shUnpack)(dir, name, !!overwrite), 'un', name);
  return r.key === 'CF' ? { count: +r.list[0], conflicts: r.list.slice(1) } : { names: r.list };
}
async function pack(term, device, win, dir, names, name) {
  if (!names.length) throw new Error('Ничего не выбрано.');
  const out = /\.(zip|tar|tgz|tar\.(gz|xz|bz2))$/i.test(name) ? name : name + '.zip';
  const r = await go(term, device, (win ? psPack : shPack)(dir, names, out), 'pack', out);
  if (r.key === 'EX') throw new Error(`«${out}» уже есть в этой папке. Выберите другое имя.`);
  return { names: [out] };
}
module.exports = { unpack, pack, isArchive };
