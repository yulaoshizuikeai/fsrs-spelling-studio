import sys
hasattr(sys.stdout, 'reconfigure') and sys.stdout.reconfigure(encoding='utf-8')

import csv
import json
import os
import re
from collections import Counter

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, 'data', 'raw')
OUT_JS = os.path.join(BASE, 'data', 'words.js')
OUT_JSON = os.path.join(BASE, 'data', 'words.json')

UNIT_TITLES = {
    'B1': {
        'U1': 'Laugh out loud!',
        'U2': 'Onwards and upwards',
        'U3': 'Faster, higher, stronger',
        'U4': 'Meeting the muse',
        'U5': 'Revealing nature',
        'U6': 'Nurturing nature',
    },
    'B2': {
        'U1': 'Growing up',
        'U2': 'Improving yourself',
        'U3': 'Times change!',
        'U4': 'Breaking boundaries',
        'U5': 'A delicate world',
        'U6': 'Survival',
    }
}

def load_vault_b1_u1_u3():
    """Optional external HTML dataset override via VOCAB_SOURCE_HTML env var."""
    vault_html = os.environ.get('VOCAB_SOURCE_HTML', '')
    lookup = {}
    if not vault_html or not os.path.exists(vault_html):
        return lookup
    with open(vault_html, encoding='utf-8') as f:
        text = f.read()
    m = re.search(r'const ALL_WORDS = (\[[\s\S]*?\n\]);', text)
    if not m:
        return lookup
    for item in json.loads(m.group(1)):
        key = item['word'].strip().lower()
        lookup[key] = item
    return lookup

VARIANT_MAP = {
    'licence': (['license'], 'UK'),
    'favour': (['favor'], 'UK'),
    'in favour of': (['in favor of'], 'UK'),
    'emphasise': (['emphasize'], 'UK'),
    'centimetre': (['centimeter'], 'UK'),
    'humour': (['humor'], 'UK'),
    'brand of humour': (['brand of humor'], 'UK'),
    'chilli': (['chili'], 'UK'),
    'racoon': (['raccoon'], ''),
}


def get_variants(word):
    """Return (variants_list, variant_tag) for a word or phrase."""
    key = word.strip().lower()
    if key in VARIANT_MAP:
        alts, tag = VARIANT_MAP[key]
        # Preserve leading capitalization if original word is capitalized
        if word[:1].isupper():
            alts = [a[:1].upper() + a[1:] for a in alts]
        return list(alts), tag
    return [], ''


def load_existing_baseline():
    """Load existing data/words.json so rebuilds preserve curated fields when VOCAB_SOURCE_HTML is absent."""
    baseline = {}
    if not os.path.exists(OUT_JSON):
        return baseline
    with open(OUT_JSON, encoding='utf-8') as f:
        data = json.load(f)
    for item in data:
        wid = item.get('id')
        if wid:
            baseline[wid] = item
    return baseline


def load_dict_phonetics():
    """Build word -> {uk, us, trans} lookup from qwerty-learner dicts + local CSV."""
    lookup = {}
    for fn in ['gz_luan.json', 'cet4.json', 'cet6.json']:
        p = os.path.join(RAW, fn)
        if not os.path.exists(p):
            continue
        with open(p, encoding='utf-8') as f:
            data = json.load(f)
        for item in data:
            w = item.get('name', '').strip().lower()
            if not w:
                continue
            if w not in lookup:
                lookup[w] = {
                    'uk': item.get('ukphone', '') or '',
                    'us': item.get('usphone', '') or '',
                    'trans': item.get('trans', []) or []
                }
            else:
                if not lookup[w]['uk'] and item.get('ukphone'):
                    lookup[w]['uk'] = item['ukphone']
                if not lookup[w]['us'] and item.get('usphone'):
                    lookup[w]['us'] = item['usphone']

    # Optional local CSV fallback via VOCAB_SOURCE_CSV env var
    csv_path = os.environ.get('VOCAB_SOURCE_CSV', '')
    if csv_path and os.path.exists(csv_path):
        with open(csv_path, encoding='utf-8-sig') as f:
            reader = csv.DictReader(f)
            for row in reader:
                w = (row.get('Word') or '').strip().lower()
                ph = (row.get('Phonetic') or '').strip()
                if w and ph:
                    cleaned = ph.strip('/')
                    if w not in lookup:
                        lookup[w] = {'uk': cleaned, 'us': cleaned, 'trans': []}
                    elif not lookup[w]['uk'] and not lookup[w]['us']:
                        lookup[w]['uk'] = cleaned
                        lookup[w]['us'] = cleaned
    return lookup

def parse_csv_meanings(fn):
    p = os.path.join(RAW, fn)
    res = {}
    with open(p, encoding='utf-8-sig') as f:
        for row in csv.reader(f):
            if len(row) >= 2:
                word = row[0].strip()
                raw_def = row[1].strip()
                res[word.lower()] = raw_def
    return res

MANUAL_MEANINGS = {
    "beyond one's expectations": ('phr.', '超出某人的预期', ''),
    'be a disgrace': ('phr.', '是耻辱，是丢脸的事', ''),
    'personal finances': ('phr.', '个人财务状况', ''),
    'reform and opening-up': ('phr.', '改革开放', ''),
    'the belt and road initiative': ('phr.', '“一带一路”倡议', ''),
    'ebola': ('n.', '埃博拉病毒（病）', ''),
    'bring ... under control': ('phr.', '使……处于控制之下', ''),
    'wasp': ('n.', '黄蜂；胡蜂', ''),
    'emoji': ('n.', '表情符号（源于日语“绘文字”）', ''),
    'varied': ('adj.', '多变的；各式各样的；杂色的', 'v. 改变；使多样化（过去式/过去分词）'),
    'disheartened': ('adj.', '沮丧的；灰心的', 'v. 使沮丧；使泄气（过去式/过去分词）'),
    'convincing': ('adj.', '令人信服的；有说服力的', 'v. 使相信；使明白（现在分词）'),
    'headphones': ('n.', '耳机；听筒；头戴式受话器', ''),
    'emphasise': ('vt.', '（英）强调；加强…的语气', ''),
    'comb-like': ('adj.', '梳状的；栉齿状的', ''),
    'mirror-like': ('adj.', '镜样的；如镜面般的', ''),
    'textspeak': ('n.', '火星文；简讯文', ''),
}

def clean_definition(word, raw_def):
    """Extract clean (pos, main_meaning, extra_meaning) from maimemo CSV definition."""
    lines = [ln.strip() for ln in raw_def.splitlines() if ln.strip()]
    if not lines:
        return ('phr.' if ' ' in word else '', '', '')

    first = lines[0]
    pos = ''
    main = first

    # Match leading POS like "n.", "vt.", "adj.", "adv.", "v.", "vi.", "prep.", "conj.", "na."
    m = re.match(r'^([a-z]+\.)\s*(.*)$', first, re.IGNORECASE)
    if m:
        raw_pos = m.group(1).lower()
        body = m.group(2).strip()
        if raw_pos == 'na.':
            pos = 'phr.'
        else:
            pos = raw_pos
        main = body
    elif ' ' in word:
        pos = 'phr.'

    # Strip parenthetical Latin/ASCII synonym or scientific-name leaks (e.g. （等于testudo）, (Geochelone))
    main = re.sub(r'[（(]\s*(?:等于|同)?\s*[A-Za-z][^）)]*[）)]', '', main)
    # Clean redundant whitespace / leading junk
    main = re.sub(r'\s+', ' ', main).strip(' ;；')
    # Deduplicate semicolon segments if too long
    parts = [p.strip() for p in re.split(r'[；;]', main) if p.strip()]
    if len(parts) > 3:
        main = '；'.join(parts[:3])
    else:
        main = '；'.join(parts)

    extra_lines = []
    for ln in lines[1:3]:
        ln_clean = re.sub(r'\s+', ' ', ln).strip()
        if ln_clean:
            extra_lines.append(ln_clean)
    extra = '  |  '.join(extra_lines)
    return (pos, main, extra)

def parse_unit_list(fn):
    p = os.path.join(RAW, fn)
    items = []
    cur_unit = 'U1'
    with open(p, encoding='utf-8-sig') as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            if s.startswith('#'):
                m = re.search(r'UNIT\s*(\d+)', s, re.IGNORECASE)
                if m:
                    cur_unit = 'U' + m.group(1)
                continue
            items.append((cur_unit, s))
    return items

def format_ipa(ph):
    if not ph:
        return ''
    ph = ph.strip()
    ph = ph.replace('\u200b', '').replace('\xa0', ' ')
    ph = ph.replace("'", 'ˈ').replace('‘', 'ˈ').replace(':', 'ː')
    ph = ph.replace('ε', 'ɛ')
    ph = ph.replace('，', '; ').replace('；', '; ')
    ph = re.sub(r',(?=[A-Za-zɑɒɔəɚɛɜɝɡɪʃʊʌʒθðŋæ])', 'ˌ', ph)
    ph = re.sub(r'\s+', ' ', ph).strip()
    if not ph or ph == '—':
        return ''
    if not ph.startswith('/'):
        ph = '/' + ph
    if not ph.endswith('/'):
        ph = ph + '/'
    return ph


def lookup_dual_phonetics(key, variants, dict_lookup, existing_phonetic=''):
    """Look up (phonetic_uk, phonetic_us) from raw dicts (trying variants if needed), with existing fallback."""
    entry = dict_lookup.get(key)
    if not entry:
        for alt in variants:
            entry = dict_lookup.get(alt.strip().lower())
            if entry:
                break

    fallback = format_ipa(existing_phonetic)
    raw_uk = (entry.get('uk') if entry else '') or ''
    raw_us = (entry.get('us') if entry else '') or ''

    phonetic_uk = format_ipa(raw_uk) or fallback
    phonetic_us = format_ipa(raw_us) or fallback
    return phonetic_uk, phonetic_us


SYLLABLE_MAP = {
    'abstract': 'ab·stract',
    'access': 'ac·cess',
    'accessible': 'ac·ces·si·ble',
    'adaptation': 'ad·ap·ta·tion',
    'adulthood': 'a·dult·hood',
    'advanced': 'ad·vanced',
    'advertise': 'ad·ver·tise',
    'advertisement': 'ad·ver·tise·ment',
    'agency': 'a·gen·cy',
    'airline': 'air·line',
    'alongside': 'a·long·side',
    'altitude': 'al·ti·tude',
    'altogether': 'al·to·geth·er',
    'ambulance': 'am·bu·lance',
    'amid': 'a·mid',
    'amusement': 'a·muse·ment',
    'ancestor': 'an·ces·tor',
    'animation': 'an·i·ma·tion',
    'ankle': 'an·kle',
    'answer': 'an·swer',
    'antelope': 'an·te·lope',
    'apparently': 'ap·par·ent·ly',
    'appetite': 'ap·pe·tite',
    'applicant': 'ap·pli·cant',
    'appreciate': 'ap·pre·ci·ate',
    'appreciative': 'ap·pre·cia·tive',
    'appropriate': 'ap·pro·pri·ate',
    'approve': 'ap·prove',
    'arithmetic': 'a·rith·me·tic',
    'aside': 'a·side',
    'assign': 'as·sign',
    'assist': 'as·sist',
    'association': 'as·so·ci·a·tion',
    'astronaut': 'as·tro·naut',
    'baboon': 'ba·boon',
    'backboard': 'back·board',
    'barber': 'bar·ber',
    'battlefield': 'bat·tle·field',
    'beaver': 'bea·ver',
    'beehive': 'bee·hive',
    'behalf': 'be·half',
    'behind': 'be·hind',
    'belief': 'be·lief',
    'beyond': 'be·yond',
    'biological': 'bi·o·log·i·cal',
    'bittersweet': 'bit·ter·sweet',
    'blanket': 'blan·ket',
    'blessing': 'bless·ing',
    'boa': 'bo·a',
    'boarder': 'board·er',
    'boundary': 'boun·da·ry',
    'cable': 'ca·ble',
    'cafeteria': 'caf·e·te·ri·a',
    'candidate': 'can·di·date',
    'capsule': 'cap·sule',
    'carry': 'car·ry',
    'category': 'cat·e·go·ry',
    'centimetre': 'cen·ti·me·tre',
    'chacma': 'chac·ma',
    'chaos': 'cha·os',
    'characteristic': 'char·ac·ter·is·tic',
    'cherish': 'cher·ish',
    'childhood': 'child·hood',
    'chilli': 'chil·li',
    'circus': 'cir·cus',
    'civil': 'civ·il',
    'civilian': 'ci·vil·ian',
    'clarify': 'clar·i·fy',
    'classic': 'clas·sic',
    'clinic': 'clin·ic',
    'coexist': 'co·ex·ist',
    'collaborate': 'col·lab·o·rate',
    'collapse': 'col·lapse',
    'combat': 'com·bat',
    'comeback': 'come·back',
    'comic': 'com·ic',
    'commit': 'com·mit',
    'commitment': 'com·mit·ment',
    'communist': 'com·mu·nist',
    'commute': 'com·mute',
    'companionship': 'com·pan·ion·ship',
    'comparison': 'com·par·i·son',
    'compensate': 'com·pen·sate',
    'compete': 'com·pete',
    'complicated': 'com·pli·ca·ted',
    'component': 'com·po·nent',
    'compose': 'com·pose',
    'composer': 'com·pos·er',
    'comrade': 'com·rade',
    'conceive': 'con·ceive',
    'concept': 'con·cept',
    'conclude': 'con·clude',
    'conclusion': 'con·clu·sion',
    'confederate': 'con·fed·er·ate',
    'consecrate': 'con·se·crate',
    'consequence': 'con·se·quence',
    'conservation': 'con·ser·va·tion',
    'conservationist': 'con·ser·va·tion·ist',
    'considerate': 'con·sid·er·ate',
    'consist': 'con·sist',
    'constantly': 'con·stant·ly',
    'constrictor': 'con·stric·tor',
    'consumption': 'con·sump·tion',
    'container': 'con·tain·er',
    'contest': 'con·test',
    'contrast': 'con·trast',
    'control': 'con·trol',
    'convincing': 'con·vin·cing',
    'cooperation': 'co·op·er·a·tion',
    'costume': 'cos·tume',
    'criterion': 'cri·te·ri·on',
    'criticism': 'crit·i·cism',
    'crucial': 'cru·cial',
    'cruel': 'cru·el',
    'cucumber': 'cu·cum·ber',
    'culture': 'cul·ture',
    'curly': 'cur·ly',
    'cybercrime': 'cy·ber·crime',
    'deadline': 'dead·line',
    'decade': 'dec·ade',
    'decline': 'de·cline',
    'decrease': 'de·crease',
    'dedicate': 'ded·i·cate',
    'defeat': 'de·feat',
    'delicate': 'del·i·cate',
    'delight': 'de·light',
    'delighted': 'de·light·ed',
    'delightful': 'de·light·ful',
    'departure': 'de·par·ture',
    'deposit': 'de·pos·it',
    'descend': 'de·scend',
    'deserve': 'de·serve',
    'detect': 'de·tect',
    'detox': 'de·tox',
    'detract': 'de·tract',
    'devote': 'de·vote',
    'devotion': 'de·vo·tion',
    'digest': 'di·gest',
    'digestion': 'di·ges·tion',
    'disgrace': 'dis·grace',
    'disheartened': 'dis·heart·ened',
    'disinfect': 'dis·in·fect',
    'dissolve': 'dis·solve',
    'distant': 'dis·tant',
    'distinct': 'dis·tinct',
    'distract': 'dis·tract',
    'district': 'dis·trict',
    'disturb': 'dis·turb',
    'division': 'di·vi·sion',
    'donation': 'do·na·tion',
    'dramatically': 'dra·mat·i·cal·ly',
    'dusty': 'dust·y',
    'ebola': 'e·bo·la',
    'ecology': 'e·col·o·gy',
    'economic': 'ec·o·nom·ic',
    'economy': 'e·con·o·my',
    'educator': 'ed·u·ca·tor',
    'elderly': 'el·der·ly',
    'elect': 'e·lect',
    'election': 'e·lec·tion',
    'eliminate': 'e·lim·i·nate',
    'elsewhere': 'else·where',
    'embarrassed': 'em·bar·rassed',
    'emission': 'e·mis·sion',
    'emoji': 'e·mo·ji',
    'emotional': 'e·mo·tion·al',
    'emotive': 'e·mo·tive',
    'emphasise': 'em·pha·sise',
    'employer': 'em·ploy·er',
    'endangered': 'en·dan·gered',
    'endurance': 'en·dur·ance',
    'endure': 'en·dure',
    'entertain': 'en·ter·tain',
    'enthusiastic': 'en·thu·si·as·tic',
    'equation': 'e·qua·tion',
    'equip': 'e·quip',
    'era': 'e·ra',
    'erosion': 'e·ro·sion',
    'essential': 'es·sen·tial',
    'estimate': 'es·ti·mate',
    'ethnic': 'eth·nic',
    'evidence': 'ev·i·dence',
    'evolution': 'ev·o·lu·tion',
    'evolve': 'e·volve',
    'examine': 'ex·am·ine',
    'expand': 'ex·pand',
    'expectation': 'ex·pec·ta·tion',
    'expectations': 'ex·pec·ta·tions',
    'explode': 'ex·plode',
    'expose': 'ex·pose',
    'exposure': 'ex·po·sure',
    'exterior': 'ex·te·ri·or',
    'facial': 'fa·cial',
    'facilitate': 'fa·cil·i·tate',
    'favour': 'fa·vour',
    'fellow': 'fel·low',
    'final': 'fi·nal',
    'finances': 'fi·nan·ces',
    'fingertip': 'fin·ger·tip',
    'firefighter': 'fire·fight·er',
    'fixture': 'fix·ture',
    'floral': 'flo·ral',
    'flourish': 'flour·ish',
    'follow': 'fol·low',
    'footstep': 'foot·step',
    'footsteps': 'foot·steps',
    'fossil': 'fos·sil',
    'fuel': 'fu·el',
    'fundraising': 'fund·rais·ing',
    'fungal': 'fun·gal',
    'fungus': 'fun·gus',
    'furniture': 'fur·ni·ture',
    'garbage': 'gar·bage',
    'garlic': 'gar·lic',
    'generate': 'gen·er·ate',
    'gentleness': 'gen·tle·ness',
    'gently': 'gen·tly',
    'genuine': 'gen·u·ine',
    'geologist': 'ge·ol·o·gist',
    'gesture': 'ges·ture',
    'giant': 'gi·ant',
    'gradual': 'grad·u·al',
    'grassland': 'grass·land',
    'greedy': 'gree·dy',
    'greeting': 'greet·ing',
    'guarantee': 'guar·an·tee',
    'habitat': 'hab·i·tat',
    'halfway': 'half·way',
    'hallow': 'hal·low',
    'harmonious': 'har·mo·ni·ous',
    'headline': 'head·line',
    'headphones': 'head·phones',
    'herbal': 'her·bal',
    'heritage': 'her·i·tage',
    'hiker': 'hi·ker',
    'hostile': 'hos·tile',
    'household': 'house·hold',
    'humble': 'hum·ble',
    'humour': 'hu·mour',
    'iguana': 'i·gua·na',
    'illuminate': 'il·lu·mi·nate',
    'immunity': 'im·mu·ni·ty',
    'impress': 'im·press',
    'incident': 'in·ci·dent',
    'inclusive': 'in·clu·sive',
    'indoors': 'in·doors',
    'infectious': 'in·fec·tious',
    'infer': 'in·fer',
    'influential': 'in·flu·en·tial',
    'inform': 'in·form',
    'ingredient': 'in·gre·di·ent',
    'inhabitant': 'in·hab·i·tant',
    'initiative': 'i·ni·tia·tive',
    'innovation': 'in·no·va·tion',
    'innovative': 'in·no·va·tive',
    'inspiring': 'in·spir·ing',
    'installation': 'in·stal·la·tion',
    'instantly': 'in·stant·ly',
    'integral': 'in·te·gral',
    'integrity': 'in·teg·ri·ty',
    'intense': 'in·tense',
    'intention': 'in·ten·tion',
    'interaction': 'in·ter·ac·tion',
    'intervention': 'in·ter·ven·tion',
    'intimately': 'in·ti·mate·ly',
    'intoxicate': 'in·tox·i·cate',
    'invasion': 'in·va·sion',
    'invest': 'in·vest',
    'item': 'i·tem',
    'journalist': 'jour·nal·ist',
    'jungle': 'jun·gle',
    'kebab': 'ke·bab',
    'landmark': 'land·mark',
    'laughing': 'laugh·ing',
    'laureate': 'lau·re·ate',
    'leadership': 'lead·er·ship',
    'legal': 'le·gal',
    'legend': 'leg·end',
    'legendary': 'leg·end·ary',
    'leisure': 'lei·sure',
    'liberty': 'lib·er·ty',
    'librarian': 'li·brar·i·an',
    'licence': 'li·cence',
    'lifelong': 'life·long',
    'likewise': 'like·wise',
    'linguist': 'lin·guist',
    'literally': 'lit·er·al·ly',
    'literary': 'lit·er·ary',
    'mangrove': 'man·grove',
    'mankind': 'man·kind',
    'manuscript': 'man·u·script',
    'massive': 'mas·sive',
    'masterpiece': 'mas·ter·piece',
    'mature': 'ma·ture',
    'meantime': 'mean·time',
    'medieval': 'me·di·e·val',
    'memorable': 'mem·o·ra·ble',
    'mighty': 'might·y',
    'migratory': 'mi·gra·tory',
    'milestone': 'mile·stone',
    'minimum': 'min·i·mum',
    'minority': 'mi·nor·i·ty',
    'miracle': 'mir·a·cle',
    'mirror': 'mir·ror',
    'mischievous': 'mis·chie·vous',
    'moderator': 'mod·er·a·tor',
    'monthly': 'month·ly',
    'morsel': 'mor·sel',
    'motion': 'mo·tion',
    'motivate': 'mo·ti·vate',
    'muddy': 'mud·dy',
    'multiply': 'mul·ti·ply',
    'mutual': 'mu·tu·al',
    'mysterious': 'mys·te·ri·ous',
    'native': 'na·tive',
    'necessity': 'ne·ces·si·ty',
    'necktie': 'neck·tie',
    'negotiable': 'ne·go·tia·ble',
    'nevertheless': 'nev·er·the·less',
    'newcomer': 'new·com·er',
    'nobly': 'no·bly',
    'nuclear': 'nu·cle·ar',
    'nutrient': 'nu·tri·ent',
    'obey': 'o·bey',
    'objectively': 'ob·jec·tive·ly',
    'occupation': 'oc·cu·pa·tion',
    'occupy': 'oc·cu·py',
    'oneself': 'one·self',
    'onto': 'on·to',
    'opening': 'o·pen·ing',
    'operator': 'op·er·a·tor',
    'opponent': 'op·po·nent',
    'optimistic': 'op·ti·mis·tic',
    'orbit': 'or·bit',
    'orchestra': 'or·ches·tra',
    'organ': 'or·gan',
    'organic': 'or·gan·ic',
    'outbreak': 'out·break',
    'outcome': 'out·come',
    'outline': 'out·line',
    'overnight': 'o·ver·night',
    'pageant': 'pag·eant',
    'parakeet': 'par·a·keet',
    'peacock': 'pea·cock',
    'penguin': 'pen·guin',
    'perfume': 'per·fume',
    'perish': 'per·ish',
    'permafrost': 'per·ma·frost',
    'permanent': 'per·ma·nent',
    'persevere': 'per·se·vere',
    'personal': 'per·son·al',
    'pesticide': 'pes·ti·cide',
    'philosophy': 'phi·los·o·phy',
    'pictograph': 'pic·to·graph',
    'pictorial': 'pic·to·ri·al',
    'plateau': 'pla·teau',
    'podium': 'po·di·um',
    'poet': 'po·et',
    'politics': 'pol·i·tics',
    'ponder': 'pon·der',
    'portion': 'por·tion',
    'postscript': 'post·script',
    'practical': 'prac·ti·cal',
    'predator': 'pred·a·tor',
    'preference': 'pref·er·ence',
    'preliminary': 'pre·lim·i·nary',
    'primeval': 'pri·me·val',
    'primitive': 'prim·i·tive',
    'princess': 'prin·cess',
    'procrastination': 'pro·cras·ti·na·tion',
    'profile': 'pro·file',
    'promote': 'pro·mote',
    'prosper': 'pros·per',
    'qualification': 'qual·i·fi·ca·tion',
    'quarter': 'quar·ter',
    'racoon': 'ra·coon',
    'radiation': 'ra·di·a·tion',
    'rarely': 'rare·ly',
    'react': 're·act',
    'realistic': 're·al·is·tic',
    'recital': 're·ci·tal',
    'reconstruction': 're·con·struc·tion',
    'reform': 're·form',
    'rejection': 're·jec·tion',
    'relieve': 're·lieve',
    'relish': 'rel·ish',
    'rely': 're·ly',
    'remark': 're·mark',
    'remarkable': 're·mark·a·ble',
    'restrict': 're·strict',
    'revelation': 'rev·e·la·tion',
    'rewarding': 're·ward·ing',
    'roller': 'rol·ler',
    'routine': 'rou·tine',
    'salary': 'sal·a·ry',
    'saleswoman': 'sales·wom·an',
    'sample': 'sam·ple',
    'scenery': 'sce·ner·y',
    'seaside': 'sea·side',
    'secondary': 'sec·ond·ary',
    'secure': 'se·cure',
    'security': 'se·cu·ri·ty',
    'selfish': 'self·ish',
    'seller': 'sel·ler',
    'semi': 'se·mi',
    'session': 'ses·sion',
    'sharpen': 'sharp·en',
    'shiny': 'shi·ny',
    'skating': 'skat·ing',
    'socialist': 'so·cial·ist',
    'solid': 'sol·id',
    'spacecraft': 'space·craft',
    'specialist': 'spe·cial·ist',
    'spiker': 'spi·ker',
    'splendid': 'splen·did',
    'stationery': 'sta·tion·ery',
    'statistic': 'sta·tis·tic',
    'status': 'sta·tus',
    'steadily': 'stead·i·ly',
    'steady': 'stead·y',
    'steely': 'steel·y',
    'stunning': 'stun·ning',
    'subsequently': 'sub·se·quent·ly',
    'substantial': 'sub·stan·tial',
    'subtle': 'sub·tle',
    'suburb': 'sub·urb',
    'suitable': 'suit·a·ble',
    'supplement': 'sup·ple·ment',
    'surgery': 'sur·ger·y',
    'suspect': 'sus·pect',
    'swallow': 'swal·low',
    'sympathy': 'sym·pa·thy',
    'tablet': 'tab·let',
    'tackle': 'tac·kle',
    'tactile': 'tac·tile',
    'teammate': 'team·mate',
    'teamwork': 'team·work',
    'technician': 'tech·ni·cian',
    'tendency': 'ten·den·cy',
    'terrifying': 'ter·ri·fy·ing',
    'textspeak': 'text·speak',
    'tibetan': 'Ti·bet·an',
    'tiresome': 'tire·some',
    'toothpaste': 'tooth·paste',
    'tortoise': 'tor·toise',
    'tournament': 'tour·na·ment',
    'towel': 'tow·el',
    'tragic': 'trag·ic',
    'under': 'un·der',
    'union': 'un·ion',
    'unmanned': 'un·manned',
    'unprecedentedly': 'un·prec·e·dent·ed·ly',
    'upset': 'up·set',
    'urban': 'ur·ban',
    'urgently': 'ur·gent·ly',
    'variation': 'var·i·a·tion',
    'varied': 'var·ied',
    'vegetation': 'veg·e·ta·tion',
    'vertebrate': 'ver·te·brate',
    'via': 'vi·a',
    'victorian': 'Vic·to·ri·an',
    'virtue': 'vir·tue',
    'virus': 'vi·rus',
    'vision': 'vi·sion',
    'visual': 'vis·u·al',
    'vital': 'vi·tal',
    'vivid': 'viv·id',
    'vomit': 'vom·it',
    'wander': 'wan·der',
    'warrior': 'war·rior',
    'wetland': 'wet·land',
    'whisper': 'whis·per',
    'witty': 'wit·ty',
    'workaday': 'work·a·day',
    'worldwide': 'world·wide',
    'worthwhile': 'worth·while',
    'worthy': 'wor·thy',
    'yoga': 'yo·ga',
}


def apply_syllable_case(orig, split_lower):
    idx = 0
    out = []
    for ch in split_lower:
        if ch == '·':
            out.append('·')
        else:
            out.append(orig[idx])
            idx += 1
    return ''.join(out)


def get_syllables(word):
    parts = re.split(r'(\s+|-|\.\.\.|\')', word)
    out = []
    for p in parts:
        if re.fullmatch(r'[A-Za-z]+', p):
            mapped = SYLLABLE_MAP.get(p.lower())
            out.append(apply_syllable_case(p, mapped) if mapped else p)
        else:
            out.append(p)
    return ''.join(out)

def main():
    vault_b1 = load_vault_b1_u1_u3()
    baseline_by_id = load_existing_baseline()
    dict_lookup = load_dict_phonetics()
    b1_defs = parse_csv_meanings('xb1_2019.csv')
    b2_defs = parse_csv_meanings('xb2_2020.csv')

    all_words = []
    idx = 0

    for book, list_fn, defs in [
        ('B1', 'xb1_list.txt', b1_defs),
        ('B2', 'xb2_list.txt', b2_defs),
    ]:
        entries = parse_unit_list(list_fn)
        for unit, word in entries:
            idx += 1
            wid = f'{book}-{unit}-{idx:03d}'
            key = word.lower()
            pos = ''
            meaning = ''
            extra = ''
            existing_phonetic = ''
            core = None
            base_item = baseline_by_id.get(wid)

            if book == 'B1' and key in vault_b1:
                v = vault_b1[key]
                pos = (v.get('pos') or '').strip()
                meaning = (v.get('meaning') or '').strip()
                ph = (v.get('phonetic') or '').strip()
                existing_phonetic = '' if ph == '—' else ph
                core = bool(v.get('core', True))
                # Pull extra secondary senses only if helpful
                if key in defs:
                    _, _, extra = clean_definition(word, defs[key])
            elif base_item and base_item.get('word') == word:
                # Preserve existing curated fields when rebuilding without VOCAB_SOURCE_HTML
                pos = (base_item.get('pos') or '').strip()
                meaning = (base_item.get('meaning') or '').strip()
                extra = (base_item.get('extra') or '').strip()
                existing_phonetic = (base_item.get('phonetic') or '').strip()
                core = base_item.get('core')
            else:
                if key in MANUAL_MEANINGS:
                    pos, meaning, extra = MANUAL_MEANINGS[key]
                else:
                    raw_def = defs.get(key, '')
                    pos, meaning, extra = clean_definition(word, raw_def)
                    if not meaning and extra:
                        meaning = extra.split('  |  ')[0]
                        extra = ''
                    if not meaning and key in dict_lookup and dict_lookup[key]['trans']:
                        meaning = '；'.join(dict_lookup[key]['trans'][:2])

            variants, variant_tag = get_variants(word)
            phonetic_uk, phonetic_us = lookup_dual_phonetics(
                key, variants, dict_lookup, existing_phonetic
            )
            phonetic = phonetic_us or phonetic_uk or format_ipa(existing_phonetic)

            if not pos and ' ' in word:
                pos = 'phr.'

            is_phrase = (' ' in word) or ('...' in word)
            all_words.append({
                'id': wid,
                'book': book,
                'bookTitle': '选择性必修一' if book == 'B1' else '选择性必修二',
                'unit': unit,
                'unitTitle': UNIT_TITLES[book][unit],
                'word': word,
                'syllables': get_syllables(word),
                'phonetic': phonetic,
                'phoneticUk': phonetic_uk,
                'phoneticUs': phonetic_us,
                'variants': variants,
                'variantTag': variant_tag,
                'pos': pos,
                'meaning': meaning,
                'extra': extra,
                'core': core,
                'isPhrase': is_phrase
            })

    os.makedirs(os.path.dirname(OUT_JS), exist_ok=True)
    with open(OUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(all_words, f, ensure_ascii=False, indent=2)

    js_content = (
        '// Auto-generated FLTRP (外研版) 选必一 (2019) & 选必二 (2020) vocabulary dataset\n'
        'window.VOCAB_META = ' + json.dumps({
            'edition': '外研版高中英语（2019/2020）',
            'unitTitles': UNIT_TITLES,
            'total': len(all_words)
        }, ensure_ascii=False, indent=2) + ';\n'
        'window.VOCAB_WORDS = ' + json.dumps(all_words, ensure_ascii=False, indent=2) + ';\n'
    )
    with open(OUT_JS, 'w', encoding='utf-8') as f:
        f.write(js_content)

    # Stats summary
    by_book_unit = Counter((w['book'], w['unit']) for w in all_words)
    with_ipa = sum(1 for w in all_words if w['phonetic'] and not w['isPhrase'])
    with_uk = sum(1 for w in all_words if w['phoneticUk'])
    with_us = sum(1 for w in all_words if w['phoneticUs'])
    with_variants = sum(1 for w in all_words if w['variants'])
    single_words = sum(1 for w in all_words if not w['isPhrase'])
    print(f'Total entries: {len(all_words)} (single words: {single_words}, with IPA: {with_ipa})')
    print(f'Dual phonetics: phoneticUk={with_uk}, phoneticUs={with_us}, variants={with_variants}')
    for k in sorted(by_book_unit):
        print(f'  {k[0]} {k[1]} ({UNIT_TITLES[k[0]][k[1]]}): {by_book_unit[k]}')
    missing_meaning = [w['word'] for w in all_words if not w['meaning']]
    print(f'Missing meanings: {len(missing_meaning)}', missing_meaning[:10])

if __name__ == '__main__':
    main()
