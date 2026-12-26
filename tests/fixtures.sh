#!/bin/sh
# Test videolarını üretir: her 2 saniyede bir beyaz flaş + bip (ses/görüntü senkronu ölçümü için).
set -e
cd "$(dirname "$0")"
canli() { # H.264 (B kareli) + Opus/AAC Matroska ve VP8 + Vorbis WebM; canlıdaki gibi süre bilgisi olmadan
  [ -f .media/canli/ok ] && return
  mkdir -p .media/canli
  ffmpeg -hide_banner -loglevel error -y -i .media/direct.mp4 -c:v copy -c:a libopus -f matroska pipe:1 > .media/canli/h264-opus.mkv
  ffmpeg -hide_banner -loglevel error -y -i .media/direct.mp4 -c copy -f matroska pipe:1 > .media/canli/h264-aac.mkv
  ffmpeg -hide_banner -loglevel error -y -i .media/hevc/v.m3u8 -c:v copy -c:a libopus -f matroska pipe:1 > .media/canli/hevc-opus.mkv
  ffmpeg -hide_banner -loglevel error -y -i .media/direct.mp4 -c:v libvpx -b:v 300k -g 50 -deadline realtime -cpu-used 8 -c:a vorbis -strict -2 -ac 2 -f webm pipe:1 > .media/canli/vp8-vorbis.webm
  touch .media/canli/ok
}
[ -f .media/ok ] && { canli; exit 0; }
rm -rf .media; mkdir -p .media; cd .media
F="ffmpeg -hide_banner -loglevel error -y"
$F -f lavfi -i "color=black:s=640x360:r=25:d=20,drawbox=w=100:h=100:x='mod(t*50,500)':y=200:c=red:t=fill,drawbox=c=white:t=fill:enable='lt(mod(t,2),0.12)'" \
   -f lavfi -i "aevalsrc='0.6*sin(880*2*PI*t)*lt(mod(t,2),0.12)':s=48000:d=20" \
   -c:v libx264 -bf 2 -g 50 -keyint_min 50 -sc_threshold 0 -pix_fmt yuv420p -b:v 600k -c:a aac -b:a 128k -movflags +faststart direct.mp4
mkdir ts aes sep dash dasht webm one range disc hevc png aac av1
$F -i direct.mp4 -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'ts/s%d.ts' ts/v.m3u8
$F -i direct.mp4 -vf scale=320:180 -c:v libx264 -bf 2 -g 50 -sc_threshold 0 -b:v 200k -c:a copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'ts/l%d.ts' ts/l.m3u8
printf '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,CODECS="avc1.42e00a,mp4a.40.2"\nl.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"\nv.m3u8\n' > ts/master.m3u8
printf '0123456789abcdef' > aes/k.key; printf 'k.key\naes/k.key\n' > aes/info
$F -i direct.mp4 -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_key_info_file aes/info -hls_segment_filename 'aes/s%d.ts' aes/v.m3u8
$F -i direct.mp4 -map 0:v -map 0:a -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_type fmp4 -master_pl_name master.m3u8 -var_stream_map 'a:0,agroup:aud,name:a v:0,agroup:aud,name:v' -hls_segment_filename 'sep/%v_%d.m4s' 'sep/%v.m3u8'
$F -i direct.mp4 -map 0:v -map 0:a -c copy -f dash -seg_duration 4 -use_template 1 -use_timeline 0 dash/m.mpd
$F -i direct.mp4 -map 0:v -map 0:a -c copy -f dash -seg_duration 4 -use_template 1 -use_timeline 1 -media_seg_name 'c-$RepresentationID$-$Time$.m4s' dasht/m.mpd
[ -f dasht/c-1--1024.m4s ] && mv dasht/c-1--1024.m4s dasht/c-1-0.m4s # ffmpeg adı manifestle uyuşmuyor
$F -i direct.mp4 -map 0:v -map 0:a -c copy -f dash -seg_duration 4 -single_file 1 one/m.mpd
$F -i direct.mp4 -map 0:v -map 0:a -c:v libvpx-vp9 -b:v 300k -g 50 -deadline realtime -cpu-used 8 -c:a libopus -f dash -seg_duration 4 -dash_segment_type webm -use_timeline 0 webm/m.mpd
$F -i direct.mp4 -map 0:v -map 0:a -c:v libsvtav1 -preset 12 -g 50 -c:a libopus -f dash -seg_duration 4 -dash_segment_type webm -use_timeline 0 av1/m.mpd
$F -i direct.mp4 -c copy -f hls -hls_time 4 -hls_playlist_type vod -hls_flags single_file range/v.m3u8
# Süreksizlik: aynı 8 sn'lik içerik iki kez, zaman damgası sıfırlanarak
$F -t 8 -i direct.mp4 -c:v libx264 -bf 2 -g 50 -sc_threshold 0 -c:a aac -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'disc/s%d.ts' disc/a.m3u8
{ grep -v ENDLIST disc/a.m3u8; echo '#EXT-X-DISCONTINUITY'; grep -A1 EXTINF disc/a.m3u8 | grep -v '^--'; echo '#EXT-X-ENDLIST'; } > disc/v.m3u8
$F -i direct.mp4 -c:v libx265 -x265-params log-level=error -preset ultrafast -c:a copy -f hls -hls_time 4 -hls_playlist_type vod hevc/v.m3u8
for i in 0 1 2 3 4; do { printf '\211PNG\r\n\032\n0000fakeheader'; cat ts/s$i.ts; } > png/s$i.png; done
sed 's/\.ts/.png/' ts/v.m3u8 > png/v.m3u8
$F -i direct.mp4 -vn -c:a copy -f adts aac/full.adts
node ../pack-aac.mjs aac
$F -i direct.mp4 -an -c:v copy -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'aac/v%d.ts' aac/v.m3u8
printf '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="TR",DEFAULT=YES,URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="a"\nv.m3u8\n' > aac/master.m3u8
sed 's#<Representation#<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/><Representation#' dash/m.mpd > dash/drm.mpd
sed "s/s3.ts/yok.ts/" ts/v.m3u8 > ts/eksik.m3u8
touch ok
cd ..; canli
