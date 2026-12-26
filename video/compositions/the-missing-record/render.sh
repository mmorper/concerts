#!/bin/zsh
# Renders one shape of the film to video/renders/YYYYMMDD-the-missing-record[-portrait].mp4
#   ./render.sh landscape | portrait [extra `hyperframes render` options]
# A project may hold only one index.html, so the phone version is the same page with its sides swapped,
# built in a scratch copy.
set -e
here=${0:a:h}; [[ -d $here/covers ]] || python3 $here/get-covers.py
shape=${1:-landscape}; [[ $# -gt 0 ]] && shift
out=${here:h:h}/renders; mkdir -p $out
[[ $shape == (landscape|portrait) ]] || { print -u2 "Usage: render.sh landscape|portrait [options]"; exit 1; }
if [[ $shape == portrait ]]; then
  tmp=$(mktemp -d); [[ -z $PREP_ONLY ]] && trap "rm -rf $tmp" EXIT
  dir=$tmp/the-missing-record; cp -R $here $dir
  sed -i '' -e 's/1920/WIDE/g; s/1080/1920/g; s/WIDE/1080/g' $dir/index.html
  name=the-missing-record-portrait
else dir=$here; name=the-missing-record; fi
[[ -n $PREP_ONLY ]] && { print $dir; exit; }
cd $dir && npx hyperframes render --quality delivery --fps 30 --output $out/$(date +%Y%m%d)-$name.mp4 "$@"
