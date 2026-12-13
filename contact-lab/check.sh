set -eu
node mirror.mjs 0 > mirror.csv
python paired.py > paired.txt
python bias.py > bias.txt
node spring.mjs 0 > upper.txt
node sweep.mjs 0 > fit.txt
python classify.py > selection.txt
node glide.mjs 0 > glide.csv
ONLY48=1 node glide.mjs 0 > glide48.csv
PYTHONPATH=../scripts python passive.py > passive.txt
ONLY48=1 PYTHONPATH=../scripts python passive.py > passive48.txt
python verify.py
