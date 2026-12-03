"""The three similarity helpers Graphify's entity deduplication uses, in plain Python.

They return exactly what datasketch 2.0.0 (MinHash and MinHashLSH with threshold 0.7 and 128 permutations) and
rapidfuzz 3.14.7 (JaroWinkler, DamerauLevenshtein) return for the calls in dedup.py, without numpy, scipy, or compiled
code. datasketch is Copyright (c) Eric Zhu and rapidfuzz is Copyright (c) Max Bachmann, both under the MIT licence.
"""
from __future__ import annotations

import hashlib
import struct
from functools import lru_cache

_MASK = 0xFFFFFFFF
# The permutations datasketch draws for 128 slots with its default seed.
_A: tuple[int, ...] = (
    3582191691, 4270784983, 1892572953, 3715639441, 982527, 1100580627, 2597016983, 4286725387,
    1260623519, 2027988865, 793182497, 3406602499, 1599963033, 3332127887, 2968344027, 1458107385,
    3408206605, 3741252147, 333433189, 2974788137, 3600853501, 2690998987, 1591023397, 210867113,
    1756231447, 3809231353, 3248004053, 1972053305, 235257659, 295613213, 1464304741, 3555906697,
    3584620975, 3927359407, 504141779, 3699672547, 1205914607, 3772079037, 1701678785, 2391345325,
    2583376155, 1855172563, 4022336275, 2600667151, 2692293247, 797152891, 1652038701, 155929203,
    3233158147, 3135500033, 3389645433, 2827350435, 730524177, 2831271345, 335478043, 2345481447,
    1458832223, 508895189, 3248219379, 1464824721, 844792893, 799426703, 3617286919, 1474497421,
    3933241131, 3537230947, 284887667, 1696949255, 1648211849, 2487899697, 2710258659, 1220802647,
    1602030745, 2433652789, 2874412649, 3543681697, 157095131, 293529319, 2148723283, 1065409445,
    4199284767, 1379850369, 2131726729, 2564055091, 2408995551, 3832266181, 2484890543, 1908035343,
    886704693, 630193459, 3847376081, 4030728237, 3509808659, 826113415, 2522126287, 3464923389,
    2471971375, 1026415355, 1116936905, 213025079, 166360907, 718316147, 1536185511, 3580811597,
    1817871633, 3525724737, 2281028421, 2567790101, 4222581295, 724897055, 458380767, 566180015,
    636665395, 978722703, 1260388839, 3921611449, 767128725, 2241792381, 1715911261, 1984407361,
    879046065, 287320367, 3556713839, 3864939139, 1669884643, 4235349659, 3557772807, 348755713,
)
_B: tuple[int, ...] = (
    214548472, 3287733501, 2301657549, 194758406, 2850976308, 601149909, 2211431878, 3403347458,
    4057003596, 127995867, 2519234709, 3792995019, 3880081671, 2322667597, 590449352, 1924060235,
    598187340, 3831694379, 3467719188, 1621712414, 1708008996, 2312516455, 710190855, 2801602349,
    3983619012, 1551604281, 1493642992, 2452463100, 3224713426, 2739486816, 3118137613, 542518282,
    3793770775, 2964406140, 2678651729, 2782062471, 3225273209, 1520156824, 1498506954, 3278061020,
    1159331476, 1531292064, 3847801996, 3233201345, 1838637662, 3785334332, 4143956457, 50118808,
    2849459538, 2139362163, 2670162785, 316934274, 492830188, 3379930844, 4078025319, 275167074,
    1932357898, 1526046390, 2484164448, 4045158889, 1752934226, 1631242710, 1018023110, 3276716738,
    3879985479, 3313975271, 2463934640, 1294333494, 12327951, 3318889349, 2650617233, 656828586,
    1402929172, 2485213814, 2263697328, 38689046, 3805092325, 3045314445, 1534461937, 2021386866,
    3902128737, 3283900085, 2677311316, 2007436298, 67951712, 1155350711, 3991902525, 3572092472,
    2967379673, 2367922581, 4283469031, 300997728, 740196857, 2029264851, 588993561, 3190150641,
    4005467022, 824445069, 2992811220, 1994202740, 283468587, 989400710, 3244689101, 2182906552,
    3237873595, 895794063, 3964360216, 211760123, 3055975561, 2228494786, 533739719, 739929909,
    85384517, 1702152612, 112575333, 461130488, 121575445, 2189618472, 1057468493, 438667483,
    3693791921, 1240033649, 2314261807, 995395021, 2374352296, 4156102094, 3616495149, 1195370327,
)
# Bands and rows datasketch selects for threshold 0.7.
_BANDS, _ROWS = 14, 9


@lru_cache(maxsize=65536)
def _permuted(value: bytes) -> tuple[int, ...]:
    h = struct.unpack("<I", hashlib.sha1(value).digest()[:4])[0]
    h ^= h >> 16
    h = (h * 0x85EBCA6B) & _MASK
    h ^= h >> 13
    h = (h * 0xC2B2AE35) & _MASK
    h ^= h >> 16
    return tuple((a * h + b) & _MASK for a, b in zip(_A, _B))


class MinHash:
    def __init__(self, num_perm: int = 128) -> None:
        if num_perm != len(_A):
            raise ValueError(f"MinHash supports {len(_A)} permutations")
        self.hashvalues: list[int] = [_MASK] * num_perm

    def update(self, value: bytes) -> None:
        self.hashvalues = list(map(min, self.hashvalues, _permuted(value)))


class MinHashLSH:
    def __init__(self, threshold: float = 0.7, num_perm: int = 128) -> None:
        if threshold != 0.7 or num_perm != len(_A):
            raise ValueError("MinHashLSH supports threshold 0.7 with 128 permutations")
        self._keys: set[str] = set()
        self._tables: list[dict[tuple[int, ...], list[str]]] = [{} for _ in range(_BANDS)]

    @staticmethod
    def _bands(minhash: MinHash) -> list[tuple[int, ...]]:
        values = minhash.hashvalues
        return [tuple(values[band * _ROWS : (band + 1) * _ROWS]) for band in range(_BANDS)]

    def insert(self, key: str, minhash: MinHash) -> None:
        if key in self._keys:
            raise ValueError("The given key already exists")
        self._keys.add(key)
        for table, band in zip(self._tables, self._bands(minhash)):
            table.setdefault(band, []).append(key)

    def query(self, minhash: MinHash) -> list[str]:
        # Insertion order, where datasketch returns an unordered set: the same candidates, repeatably.
        found: dict[str, None] = {}
        for table, band in zip(self._tables, self._bands(minhash)):
            for key in table.get(band, ()):
                found[key] = None
        return list(found)


class JaroWinkler:
    @staticmethod
    def normalized_similarity(first: str, second: str, prefix_weight: float = 0.1) -> float:
        jaro = _jaro(first, second)
        if jaro > 0.7:
            prefix = 0
            for a, b in zip(first[:4], second[:4]):
                if a != b:
                    break
                prefix += 1
            jaro += prefix * prefix_weight * (1.0 - jaro)
        return jaro


def _jaro(first: str, second: str) -> float:
    if not first and not second:
        return 1.0
    if not first or not second:
        return 0.0
    window = max(max(len(first), len(second)) // 2 - 1, 0)
    used = [False] * len(second)
    matched: list[str] = []
    for index, char in enumerate(first):
        for other in range(max(0, index - window), min(len(second), index + window + 1)):
            if not used[other] and second[other] == char:
                used[other] = True
                matched.append(char)
                break
    if not matched:
        return 0.0
    count = len(matched)
    transpositions = sum(a != b for a, b in zip(matched, (char for char, hit in zip(second, used) if hit))) // 2
    return (count / len(first) + count / len(second) + (count - transpositions) / count) / 3.0


class DamerauLevenshtein:
    @staticmethod
    def distance(first: str, second: str) -> int:
        last: dict[str, int] = {}
        rows, columns = len(first), len(second)
        infinity = rows + columns
        table = [[infinity] * (columns + 2) for _ in range(rows + 2)]
        for i in range(rows + 1):
            table[i + 1][1] = i
        for j in range(columns + 1):
            table[1][j + 1] = j
        for i in range(1, rows + 1):
            match = 0
            for j in range(1, columns + 1):
                row, column = last.get(second[j - 1], 0), match
                cost = 1
                if first[i - 1] == second[j - 1]:
                    cost, match = 0, j
                table[i + 1][j + 1] = min(
                    table[i][j] + cost, table[i + 1][j] + 1, table[i][j + 1] + 1,
                    table[row][column] + (i - row - 1) + 1 + (j - column - 1),
                )
            last[first[i - 1]] = i
        return table[rows + 1][columns + 1]
