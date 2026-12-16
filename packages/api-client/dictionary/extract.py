"""Rebuild the bundled English/Chinese reading dictionary from a pinned ECDICT CSV."""
import csv
import gzip
import hashlib
import re
import sys
from pathlib import Path

# https://github.com/skywind3000/ECDICT/blob/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv
source = Path(sys.argv[1])
if hashlib.sha256(source.read_bytes()).hexdigest() != 'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc':
    sys.exit("Unexpected ECDICT revision")

word_pattern = re.compile(r"[a-z]+(?:['-][a-z]+)*")
entries = {}
forms = {}
with source.open(encoding="utf-8", newline="") as fp:
    for row in csv.DictReader(fp):
        raw = row["word"]
        word = raw.lower()
        if not word_pattern.fullmatch(word) or len(word) > 48:
            continue
        exchange = dict(item.split(":", 1) for item in row["exchange"].split("/") if ":" in item)
        lemma = exchange.get("0", "").lower()
        frequent = any(row[k] not in ("", "0") for k in ("tag", "oxford", "collins", "frq", "bnc"))
        # Include ranked words, inflections, contractions and unranked verbs.
        if not (frequent or lemma or "'" in word or ("p" in exchange and "i" in exchange)):
            continue
        if not word_pattern.fullmatch(lemma) or word == lemma:
            lemma = ""
        meanings = [" ".join(s.split()) for s in row["translation"].replace("\\r", "").split("\\n") if s.strip()]
        general = [s for s in meanings if not s.startswith("[")]
        gloss = "；".join((general or meanings)[:5])
        if word == "a":
            gloss = "art. 一个，一种；每一"
        if not gloss:
            continue
        phonetic = " ".join(row["phonetic"].split())
        if len(gloss) > 300:
            gloss = gloss[:300] + "…"
        if word not in entries or raw == word:
            entries[word] = (phonetic, gloss, lemma)
        if not lemma and frequent:
            for code in ("p", "d", "i", "3", "s", "r", "t"):
                form = exchange.get(code, "").lower()
                if word_pattern.fullmatch(form) and form != word:
                    forms.setdefault(form, word)

# Keep both senses for words that double as inflections (e.g. saw / see).
for word, lemma in forms.items():
    if word not in entries:
        entries[word] = ("", "", lemma)
for word in ("was", "were", "is", "are", "am", "been", "being"):
    phonetic, gloss, _ = entries[word]
    entries[word] = (phonetic, gloss, "be")

rows = []
for word, (phonetic, gloss, lemma) in sorted(entries.items()):
    if lemma not in entries or not entries[lemma][1]:
        lemma = ""
    if gloss or lemma:
        rows.append("\t".join((word, phonetic, gloss, lemma)))
data = "\n".join(rows).encode("utf-8")
with Path(__file__).with_name("ecdict.tsv.gz").open("wb") as file:
    with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0) as archive:
        archive.write(data)
print(len(rows), "entries")
