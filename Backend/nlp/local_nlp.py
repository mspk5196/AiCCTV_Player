import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
import re
import os
from typing import List, Dict, Optional, Union

# Resolve default data directory relative to this file
_HERE = os.path.dirname(__file__)
DEFAULT_DATA_DIR = os.getenv("NLP_DATA_DIR", os.path.abspath(os.path.join(_HERE, "..", "data")))
DEFAULT_BASE_DATA = os.path.join(DEFAULT_DATA_DIR, os.getenv("NLP_BASE_DATA", "cmd_datas.csv"))
DEFAULT_USER_DATA = os.path.join(DEFAULT_DATA_DIR, os.getenv("NLP_USER_DATA", "cmd_datas_user.csv"))

# Backend selection: heuristic (default) | spacy | transformer
BACKEND_MODE = os.getenv("NLP_BACKEND", "").lower()
USE_SPACY_BACKEND = BACKEND_MODE == "spacy"
USE_TRANSFORMER_BACKEND = BACKEND_MODE == "transformer"

_spacy_loaded = False
_spacy_extract = None
if USE_SPACY_BACKEND:
    try:  # pragma: no cover
        from .spacy_extractor import extract_with_spacy  # type: ignore
        _spacy_extract = extract_with_spacy
        _spacy_loaded = True
    except Exception as _sp_err:  # pragma: no cover
        print(f"[NLP] spaCy backend requested but failed to load: {_sp_err}. Falling back to heuristic extractor.")

_transformer_loaded = False
_transformer_extract = None
if USE_TRANSFORMER_BACKEND and not USE_SPACY_BACKEND:
    try:  # pragma: no cover
        from .transformer_extractor import extract_with_transformer  # type: ignore
        _transformer_extract = extract_with_transformer
        _transformer_loaded = True
    except Exception as _tr_err:  # pragma: no cover
        print(f"[NLP] transformer backend requested but failed to load: {_tr_err}. Falling back to heuristic extractor.")

SINGLE_TIME_FALLBACK_MODE = os.getenv("SINGLE_TIME_FALLBACK_MODE", "plus1h").lower()

class LocalNLP:
    def __init__(self,
                 data_file: Optional[str] = None,
                 user_data_file: Optional[str] = None,
                 auto_learn: bool = True,
                 confidence_threshold: float = 0.9,
                 buffer_max: int = 20):
        # Use defaults from data directory if not provided
        self.data_file = data_file or DEFAULT_BASE_DATA
        if user_data_file is None:
            # default user data path in data dir
            user_data_file = DEFAULT_USER_DATA
        self.user_data_file = user_data_file

        self.auto_learn = auto_learn
        self.confidence_threshold = confidence_threshold
        self.buffer_max = buffer_max
        self._buffer: List[Dict[str, str]] = []

        self.model: Optional[LogisticRegression] = None
        self.vectorizer: Optional[TfidfVectorizer] = None
        self.texts: List[str] = []
        self.intents: List[str] = []
        self.entities: List[str] = []
        self.entity_map: Dict[str, str] = {}
        self.inference_learn_enabled = str(os.getenv("NLP_INFER_LEARN", "true")).lower() in {"1","true","yes","on"}
        self.inference_retrain_every = int(os.getenv("NLP_INFER_RETRAIN_EVERY", "10") or 10)
        self._inference_added = 0

        self.load_data()

    def load_data(self):
        if not os.path.isfile(self.data_file):
            # Fallback to legacy location one level up (Backend/cmd_datas.csv)
            legacy_base = os.path.abspath(os.path.join(_HERE, "..", "cmd_datas.csv"))
            if os.path.isfile(legacy_base):
                self.data_file = legacy_base
            else:
                raise FileNotFoundError(f"Base data file not found: {self.data_file}")

        df_base = pd.read_csv(self.data_file)
        frames = [df_base]
        if os.path.isfile(self.user_data_file):
            try:
                df_user = pd.read_csv(self.user_data_file)
                frames.append(df_user)
            except Exception:
                pass
        else:
            # Fallback to legacy location for user data
            legacy_user = os.path.abspath(os.path.join(_HERE, "..", "cmd_datas_user.csv"))
            if os.path.isfile(legacy_user):
                try:
                    df_user = pd.read_csv(legacy_user)
                    frames.append(df_user)
                except Exception:
                    pass
        df = pd.concat(frames, ignore_index=True)
        df = df.drop_duplicates(subset=['text']).reset_index(drop=True)

        self.texts = df['text'].tolist()
        self.intents = df['intent'].tolist()
        self.entities = df['entities'].tolist()

        self.vectorizer = TfidfVectorizer(lowercase=True)
        X = self.vectorizer.fit_transform(self.texts)
        self.model = LogisticRegression(max_iter=1000)
        self.model.fit(X, self.intents)

        self.entity_map = {t.lower(): e for t, e in zip(self.texts, self.entities)}
        print(f"NLP Model trained on {len(self.texts)} examples (base + user).")

    def learn_example(self,
                      text: str,
                      intent: str,
                      entities: Union[Dict[str, str], str, None] = None,
                      retrain: bool = True):
        if not text or not intent:
            return False
        ent_str = self._serialize_entities(entities)
        self._append_user_example(text, intent, ent_str)
        if retrain:
            self.load_data()
        return True

    def flush_auto_learning(self):
        if not self._buffer:
            return 0
        flushed = 0
        for item in self._buffer:
            self._append_user_example(item['text'], item['intent'], item['entities'])
            flushed += 1
        self._buffer.clear()
        self.load_data()
        return flushed

    def toggle_auto_learn(self, enabled: bool):
        self.auto_learn = enabled

    def retrain(self):
        self.load_data()

    def _append_user_example(self, text: str, intent: str, entities: str):
        # Ensure data directory exists
        os.makedirs(os.path.dirname(self.user_data_file), exist_ok=True)
        header_needed = not os.path.isfile(self.user_data_file)
        with open(self.user_data_file, 'a', encoding='utf-8') as f:
            if header_needed:
                f.write('text,intent,entities\n')
            safe_entities = entities.replace('\n', ' ').replace(',', ' ')
            safe_text = text.replace('\n', ' ').replace(',', ' ')
            safe_intent = intent.replace('\n', ' ').replace(',', ' ')
            f.write(f"{safe_text},{safe_intent},{safe_entities}\n")

    def _serialize_entities(self, entities: Union[Dict[str, str], str, None]) -> str:
        if entities is None:
            return ''
        if isinstance(entities, str):
            return entities
        return ';'.join([f"{k}={v}" for k,v in entities.items()])

    def _maybe_auto_learn(self, text: str, intent: str, score: float, entities: Dict[str, str]):
        if not self.auto_learn or score < self.confidence_threshold:
            return
        if any(b['text'].lower() == text.lower() for b in self._buffer):
            return
        serialized = self._serialize_entities(entities)
        self._buffer.append({'text': text, 'intent': intent, 'entities': serialized})
        if len(self._buffer) >= self.buffer_max:
            self.flush_auto_learning()

    def predict_intent(self, command_text):
        X = self.vectorizer.transform([command_text])
        intent = self.model.predict(X)[0]
        proba = self.model.predict_proba(X)[0]
        score = float(proba.max())
        entities = self.extract_entities(command_text)
        lc = command_text.lower()
        if intent != 'playback':
            playback_range_pattern = r"(?:(?:show\s+)?play\s*back|(?:show\s+)?playback|play)\s+from\s+\d{1,2}(?::\d{2})?\s*(?:a\.m\.|p\.m\.|am|pm)\s+to\s+\d{1,2}(?::\d{2})?\s*(?:a\.m\.|p\.m\.|am|pm)"
            if re.search(playback_range_pattern, lc):
                intent = 'playback'
        if intent != 'playback' and entities.get('start_time') and entities.get('end_time'):
            intent = 'playback'
        self._maybe_auto_learn(command_text, intent, score, entities)
        self.learn_from_inference(command_text, intent, entities, score)
        return {"intent": intent, "score": score, "entities": entities}

    def learn_from_inference(self, text: str, intent: str, entities: Dict[str,str], score: float) -> bool:
        if not self.inference_learn_enabled:
            return False
        if not text or not intent:
            return False
        if any(t.lower() == text.lower() for t in self.texts):
            return False
        ent_with_score = entities.copy() if entities else {}
        ent_with_score['pred_score'] = f"{score:.4f}"
        serialized = self._serialize_entities(ent_with_score)
        try:
            self._append_user_example(text, intent, serialized)
            self._inference_added += 1
            if self._inference_added % max(1, self.inference_retrain_every) == 0:
                self.load_data()
            return True
        except Exception:
            return False

    def extract_entities(self, command_text):
        text_lc = command_text.lower()
        merged: Dict[str,str] = {}
        if USE_SPACY_BACKEND and _spacy_loaded and _spacy_extract:
            try:
                spacy_ents = _spacy_extract(command_text)
                for k,v in spacy_ents.items():
                    merged[k] = v if isinstance(v,str) else str(v)
            except Exception as se:  # pragma: no cover
                print(f"[NLP] spaCy extraction error: {se}")
        elif USE_TRANSFORMER_BACKEND and _transformer_loaded and _transformer_extract:
            try:
                tr_ents = _transformer_extract(command_text)
                for k,v in tr_ents.items():
                    merged[k] = v if isinstance(v,str) else str(v)
            except Exception as te:  # pragma: no cover
                print(f"[NLP] transformer extraction error: {te}")

        part_of_day = None
        for pod, variants in {
            'morning': ['morning','முற்பகல்'],
            'afternoon': ['afternoon','பிற்பகல்'],
            'evening': ['evening','சாயங்கால'],
            'night': ['night','இரவு']
        }.items():
            if any(v in text_lc for v in variants):
                part_of_day = pod
                break

        numeric_range = re.search(r"\bfrom\s+(\d{1,2})(?:[:.](\d{1,2}))?\s*(?:to|-|until|till)\s+(\d{1,2})(?:[:.](\d{1,2}))?\b", text_lc)
        single_from = re.search(r"\bfrom\s+(\d{1,2})(?:[:.](\d{1,2}))?\b(?!\s*(?:to|-|until|till))", text_lc)
        pod_phrases = {
            'morning': re.search(r"\b(\d{1,2})(?:[:.](\d{1,2}))?\s+in\s+the\s+morning\b", text_lc),
            'afternoon': re.search(r"\b(\d{1,2})(?:[:.](\d{1,2}))?\s+in\s+the\s+afternoon\b", text_lc),
            'evening': re.search(r"\b(\d{1,2})(?:[:.](\d{1,2}))?\s+in\s+the\s+evening\b", text_lc),
            'night': re.search(r"\b(\d{1,2})(?:[:.](\d{1,2}))?\s+(?:at|in\s+the)\s+night\b", text_lc)
        }
        pod_reverse = re.search(r"\b(morning|afternoon|evening|night)\s+(?:at\s+)?(\d{1,2})(?:[:.](\d{2}))?\b", text_lc)
        at_time = re.search(r"\bat\s+(\d{1,2})(?:[:.](\d{2}))?\b", text_lc)

        collected: dict[str,str] = {}
        for base, entity_str in self.entity_map.items():
            if base in text_lc or text_lc in base:
                try:
                    for pair in [p for p in entity_str.split(';') if p]:
                        if '=' in pair:
                            k,v = pair.split('=',1)
                            if k.strip() and v.strip():
                                collected[k.strip()] = v.strip()
                except Exception:
                    pass

        entities: dict[str,str] = collected.copy()
        for k,v in merged.items():
            if k not in entities:
                entities[k] = v
        if part_of_day and 'part_of_day' not in entities:
            entities['part_of_day'] = part_of_day
        time_token = r"\d{1,2}(?::|\.)\d{1,2}\s*(?:a\.m\.|p\.m\.|am|pm)|\d{1,2}\s*(?:a\.m\.|p\.m\.|am|pm)"
        range_match = re.search(rf"from\s+({time_token})\s+to\s+({time_token})", text_lc)
        if not range_match:
            range_match = re.search(rf"({time_token})\s*(?:-|to)\s*({time_token})", text_lc)
        if range_match:
            entities['start_time'] = re.sub(r"\s+", "", range_match.group(1))
            entities['end_time'] = re.sub(r"\s+", "", range_match.group(2))

        if 'start_time' not in entities:
            oclock_match = re.search(r"\b(\d{1,2})\s*(?:o['’]?\s*clock|o\s*clock|o'clock)\b", text_lc)
            if oclock_match:
                hour = int(oclock_match.group(1))
                if part_of_day == 'morning' and 1 <= hour <= 11:
                    entities['start_time'] = f"{hour}:00am"
                elif part_of_day in {'afternoon','evening','night'}:
                    if hour == 12:
                        entities['start_time'] = "12:00pm"
                    else:
                        entities['start_time'] = f"{hour}:00pm"
                else:
                    entities['start_time'] = f"{hour:02d}:00"

        all_times = re.findall(r"\b(\d{1,2})(?:[:.](\d{1,2}))?\s*(a\.m\.|p\.m\.|am|pm)\b", text_lc)
        if all_times and 'start_time' not in entities:
            if len(all_times) == 1:
                h, m, ap = all_times[0]
                minute = (m or '00').zfill(2)
                entities['time'] = f"{h}:{minute}{ap.replace('.', '')}"
            else:
                h1,m1,ap1 = all_times[0]
                h2,m2,ap2 = all_times[-1]
                entities['start_time'] = f"{h1}:{(m1 or '00').zfill(2)}{ap1}"
                entities['end_time'] = f"{h2}:{(m2 or '00').zfill(2)}{ap2}"

        if numeric_range and 'start_time' not in entities and 'end_time' not in entities:
            h1 = int(numeric_range.group(1)); m1 = numeric_range.group(2) or '00'
            h2 = int(numeric_range.group(3)); m2 = numeric_range.group(4) or '00'
            if 0 <= h1 <= 23 and 0 <= h2 <= 23:
                entities['start_time'] = f"{h1:02d}:{(m1 if len(m1)==2 else m1.zfill(2)) if m1 else '00'}"
                entities['end_time'] = f"{h2:02d}:{(m2 if len(m2)==2 else m2.zfill(2)) if m2 else '00'}"

        if single_from and 'start_time' not in entities:
            fh = int(single_from.group(1)); fm = single_from.group(2) or '00'
            if 0 <= fh <= 23:
                entities['start_time'] = f"{fh:02d}:{(fm if len(fm)==2 else fm.zfill(2)) if fm else '00'}"

        if 'start_time' not in entities:
            for pod_lbl, match in pod_phrases.items():
                if match:
                    hh = int(match.group(1)); mm = match.group(2) or '00'
                    if pod_lbl == 'afternoon' and 1 <= hh <= 11:
                        hh += 12
                    if pod_lbl in {'evening','night'} and 1 <= hh <= 11:
                        hh += 12
                    entities['start_time'] = f"{hh:02d}:{(mm if len(mm)==2 else mm.zfill(2)) if mm else '00'}"
                    entities['part_of_day'] = entities.get('part_of_day', pod_lbl)
                    break
        if 'start_time' not in entities and pod_reverse:
            pod_lbl = pod_reverse.group(1)
            hh = int(pod_reverse.group(2)); mm = pod_reverse.group(3) or '00'
            if pod_lbl == 'afternoon' and 1 <= hh <= 11:
                hh += 12
            if pod_lbl in {'evening','night'} and 1 <= hh <= 11:
                hh += 12
            entities['start_time'] = f"{hh:02d}:{(mm if len(mm)==2 else mm.zfill(2)) if mm else '00'}"
            entities['part_of_day'] = entities.get('part_of_day', pod_lbl)
        if 'start_time' not in entities and part_of_day and at_time:
            hh = int(at_time.group(1)); mm = at_time.group(2) or '00'
            if part_of_day == 'afternoon' and 1 <= hh <= 11:
                hh += 12
            if part_of_day in {'evening','night'} and 1 <= hh <= 11:
                hh += 12
            entities['start_time'] = f"{hh:02d}:{(mm if len(mm)==2 else mm.zfill(2)) if mm else '00'}"

        if any(w in text_lc for w in ["left", "right", "up", "down"]):
            if 'direction' not in entities:
                for d in ["left","right","up","down"]:
                    if d in text_lc:
                        entities['direction'] = d
                        break

        if 'camera' not in entities:
            cam_match = re.search(r"\b(cam(?:era)?|channel|ch)\s*(\d{1,3})\b", text_lc)
            if cam_match:
                entities['camera'] = str(int(cam_match.group(2)))
            else:
                word_nums = {
                    'one':1,'two':2,'three':3,'four':4,'five':5,'six':6,'seven':7,'eight':8,'nine':9,'ten':10,'eleven':11,'twelve':12
                }
                cam_word = re.search(r"\b(cam(?:era)?|channel|ch)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b", text_lc)
                if cam_word:
                    entities['camera'] = str(word_nums[cam_word.group(2)])

        loc_match = re.search(r"in\s+([a-zA-Z]+)", text_lc)
        if loc_match and 'location' not in entities:
            entities['location'] = loc_match.group(1)

        today_words = {"day before yesterday":-2, "yesterday":-1, "today":0, "tomorrow":1, "day after tomorrow":2}
        from datetime import date, timedelta
        if 'date' not in entities and 'date_range_start' not in entities:
            found_rel = []
            for phrase, offset in today_words.items():
                for m_rel in re.finditer(r"\b" + re.escape(phrase) + r"\b", text_lc):
                    found_rel.append((m_rel.start(), phrase, offset))
            if found_rel:
                found_rel.sort(key=lambda x: x[0])
                date_list = []
                for _, _, off in found_rel:
                    d_iso = (date.today() + timedelta(days=off)).isoformat()
                    date_list.append(d_iso)
                uniq_dates = []
                for d_iso in date_list:
                    if d_iso not in uniq_dates:
                        uniq_dates.append(d_iso)
                if len(uniq_dates) == 1:
                    entities['date'] = uniq_dates[0]
                    entities['date_range_start'] = uniq_dates[0]
                    entities['date_range_end'] = uniq_dates[0]
                else:
                    entities['date_range_start'] = uniq_dates[0]
                    entities['date_range_end'] = uniq_dates[-1]

        if 'date' not in entities:
            today = date.today()
            def month_bounds(dt):
                from calendar import monthrange
                first = dt.replace(day=1)
                last = dt.replace(day=monthrange(dt.year, dt.month)[1])
                return first, last
            def week_bounds(dt):
                start = dt - timedelta(days=dt.weekday())
                end = start + timedelta(days=6)
                return start, end

            if 'last month' in text_lc:
                prev_month = (today.replace(day=1) - timedelta(days=1))
                first, last = month_bounds(prev_month)
                entities['date_range_start'] = first.isoformat()
                entities['date_range_end'] = last.isoformat()
            elif 'next month' in text_lc:
                next_month = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
                first, last = month_bounds(next_month)
                entities['date_range_start'] = first.isoformat()
                entities['date_range_end'] = last.isoformat()
            elif 'this month' in text_lc or 'current month' in text_lc:
                first, last = month_bounds(today)
                entities['date_range_start'] = first.isoformat()
                entities['date_range_end'] = last.isoformat()

            if 'last week' in text_lc:
                start, end = week_bounds(today - timedelta(days=7))
                entities['date_range_start'] = start.isoformat()
                entities['date_range_end'] = end.isoformat()
            elif 'next week' in text_lc:
                start, end = week_bounds(today + timedelta(days=7))
                entities['date_range_start'] = start.isoformat()
                entities['date_range_end'] = end.isoformat()
            elif ('this week' in text_lc or 'current week' in text_lc) and 'date_range_start' not in entities:
                start, end = week_bounds(today)
                entities['date_range_start'] = start.isoformat()
                entities['date_range_end'] = end.isoformat()

        m_num = re.search(r"\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b", text_lc)
        if m_num and 'date' not in entities:
            d = int(m_num.group(1))
            m = int(m_num.group(2))
            y = m_num.group(3)
            if y:
                y = int(y if len(y) == 4 else ('20'+y))
            else:
                y = date.today().year
            try:
                entities['date'] = date(y,m,d).isoformat()
            except Exception:
                pass

        if 'date' not in entities:
            m_name = re.search(r"\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\w*(?:\s+(\d{4}))?\b", text_lc)
            if m_name:
                d = int(m_name.group(1))
                mon_token = m_name.group(2)
                y = int(m_name.group(3)) if m_name.group(3) else date.today().year
                month_alias = {
                    'jan':1,'feb':2,'mar':3,'apr':4,'may':5,'jun':6,
                    'jul':7,'aug':8,'sep':9,'sept':9,'oct':10,'nov':11,'dec':12
                }
                mm = month_alias.get(mon_token[:3])
                if mm:
                    try:
                        entities['date'] = date(y,mm,d).isoformat()
                    except Exception:
                        pass

        if 'date' not in entities:
            m_name2 = re.search(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\w*\s+(\d{1,2})(?:,?\s*(\d{4}))?\b", text_lc)
            if m_name2:
                mon_token = m_name2.group(1)
                d = int(m_name2.group(2))
                y = int(m_name2.group(3)) if m_name2.group(3) else date.today().year
                month_alias = {
                    'jan':1,'feb':2,'mar':3,'apr':4,'may':5,'jun':6,
                    'jul':7,'aug':8,'sep':9,'sept':9,'oct':10,'nov':11,'dec':12
                }
                mm = month_alias.get(mon_token[:3])
                if mm:
                    try:
                        entities['date'] = date(y,mm,d).isoformat()
                    except Exception:
                        pass

        entities = self._normalize_time_entities(entities)
        return entities

    @staticmethod
    def _to_24h(t_ampm: str) -> str:
        if not t_ampm:
            return t_ampm
        t = t_ampm.lower().replace('.', '')
        t = re.sub(r"\s+", "", t)
        m = re.match(r"^(\d{1,2})(?::|\.|-)?(\d{1,2})?(am|pm)$", t)
        if not m:
            return t_ampm
        h = int(m.group(1)); minute = (m.group(2) or '00').zfill(2); ap = m.group(3)
        if ap == 'am':
            if h == 12: h = 0
        else:
            if h != 12: h += 12
        return f"{h:02d}:{minute}"

    def _normalize_time_entities(self, entities: dict):
        if 'time' in entities and 'start_time' not in entities and 'end_time' not in entities:
            entities['start_time'] = entities.pop('time')
        for key in ['start_time','end_time']:
            if key in entities:
                entities[key] = self._to_24h(entities[key])
        if 'start_time' in entities and 'end_time' not in entities:
            from datetime import datetime as _dt, timedelta as _td, date as _date
            start_raw = entities['start_time']
            m = re.match(r"^(\d{1,2})(?::(\d{2}))?$", start_raw)
            if m:
                sh = int(m.group(1)); sm = int(m.group(2) or '00')
            else:
                entities['end_time'] = start_raw
                entities['fallback_strategy'] = 'unparsed_echo'
                return entities
            part_of_day = entities.get('part_of_day')
            today = _date.today()
            date_str = entities.get('date')
            date_obj = None
            if date_str:
                try:
                    date_obj = _dt.strptime(date_str, '%Y-%m-%d').date()
                except Exception:
                    date_obj = None
            def fmt(h,mi):
                return f"{h:02d}:{mi:02d}"
            plus1_total = sh*60 + sm + 60
            plus1h_h = plus1_total // 60
            plus1h_m = plus1_total % 60
            if plus1h_h > 23:
                plus1h_h, plus1h_m = 23, 59
            pod_windows = {
                'morning': (6*60, 12*60),
                'afternoon': (12*60, 17*60),
                'evening': (17*60, 21*60),
                'night': (21*60, 24*60-1)
            }
            if SINGLE_TIME_FALLBACK_MODE == 'partofday' and part_of_day in pod_windows:
                start_minutes = sh*60 + sm
                window_start, window_end = pod_windows[part_of_day]
                if window_start <= start_minutes <= window_end:
                    end_candidate = min(window_end, start_minutes + 60)
                    eh = end_candidate // 60; em = end_candidate % 60
                    entities['end_time'] = fmt(eh, em)
                    entities['fallback_strategy'] = 'partofday_window'
                else:
                    entities['end_time'] = fmt(plus1h_h, plus1h_m)
                    entities['fallback_strategy'] = 'plus1h_outside_window'
            elif SINGLE_TIME_FALLBACK_MODE == 'now':
                now = _dt.now()
                now_h = now.hour; now_m = now.minute
                if (date_obj and date_obj < today) or (date_obj == today and (now_h*60 + now_m) < (sh*60 + sm)):
                    entities['end_time'] = fmt(plus1h_h, plus1h_m)
                    entities['fallback_strategy'] = 'plus1h_guard_for_past_or_inversion'
                else:
                    entities['end_time'] = fmt(now_h, now_m)
                    entities['fallback_strategy'] = 'now'
            else:
                entities['end_time'] = fmt(plus1h_h, plus1h_m)
                entities['fallback_strategy'] = 'plus1h'
            return entities
        return entities
