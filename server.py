import datetime
import difflib
import ipaddress
import json
import os
import re
import socket
import sqlite3
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENV_PATH = ROOT / '.env'


def load_env():
    if ENV_PATH.exists():
        for line in ENV_PATH.read_text(encoding='utf-8').splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                k, v = line.split('=', 1)
                os.environ[k.strip()] = v.strip()


def save_env_vars(updates: dict):
    lines = ENV_PATH.read_text(encoding='utf-8').splitlines() if ENV_PATH.exists() else []
    remaining = {k: str(v).strip() for k, v in updates.items() if v is not None}
    new_lines = []
    for line in lines:
        if '=' in line and not line.lstrip().startswith('#'):
            k = line.split('=', 1)[0].strip()
            if k in remaining:
                new_lines.append(f'{k}={remaining.pop(k)}')
                continue
        new_lines.append(line)
    for k, v in remaining.items():
        if v:
            new_lines.append(f'{k}={v}')
    ENV_PATH.write_text('\n'.join(new_lines) + ('\n' if new_lines else ''), encoding='utf-8')
    load_env()


load_env()

DB = ROOT / 'leads.sqlite3'
LOCK = threading.Lock()
AI_LOCK = threading.Lock()


def get_cap(provider='serpapi'):
    if provider == 'serper':
        return max(0, min(5000, int(os.getenv('SERPER_LIMIT', '2500'))))
    return max(0, min(1000, int(os.getenv('SEARCH_LIMIT', '250'))))


def database():
    c = sqlite3.connect(DB)
    c.execute('CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
    c.execute('CREATE TABLE IF NOT EXISTS quota (month TEXT PRIMARY KEY, used INTEGER NOT NULL)')
    c.execute('CREATE TABLE IF NOT EXISTS provider_quota (provider TEXT, month TEXT, used INTEGER NOT NULL, PRIMARY KEY (provider, month))')
    c.execute('''CREATE TABLE IF NOT EXISTS search_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        query_key TEXT NOT NULL,
        segment TEXT,
        city TEXT,
        source TEXT,
        count INTEGER,
        created_at TEXT
    )''')
    return c


def load_leads():
    with database() as c:
        return [json.loads(r[0]) for r in c.execute('SELECT payload FROM leads')]


def upsert_lead(lead):
    if not isinstance(lead, dict) or not lead.get('id') or not str(lead.get('name', '')).strip():
        raise ValueError('Dados do lead inválidos.')
    with database() as c:
        c.execute(
            'INSERT OR REPLACE INTO leads (id, payload) VALUES (?, ?)',
            (str(lead['id']), json.dumps(lead, ensure_ascii=False)),
        )


def bulk_upsert_leads(rows):
    if not isinstance(rows, list) or len(rows) > 10000:
        raise ValueError('Lista de leads inválida.')
    valid = []
    for x in rows:
        if isinstance(x, dict) and x.get('id') and str(x.get('name', '')).strip():
            valid.append((str(x['id']), json.dumps(x, ensure_ascii=False)))
    with database() as c:
        c.executemany('INSERT OR REPLACE INTO leads (id, payload) VALUES (?, ?)', valid)
    return len(valid)


def delete_lead(lead_id):
    if not lead_id:
        raise ValueError('ID inválido.')
    with database() as c:
        c.execute('DELETE FROM leads WHERE id = ?', (str(lead_id),))


def get_search_history():
    with database() as c:
        rows = c.execute(
            'SELECT query_key, segment, city, source, count, created_at FROM search_history ORDER BY id DESC LIMIT 15'
        ).fetchall()
        return [
            {
                'query_key': r[0],
                'segment': r[1],
                'city': r[2],
                'source': r[3],
                'count': r[4],
                'created_at': r[5],
            }
            for r in rows
        ]


def save_search_history(query_key, segment, city, source, count):
    with database() as c:
        c.execute(
            'INSERT INTO search_history (query_key, segment, city, source, count, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            (query_key, segment, city, source, count, datetime.datetime.now().strftime('%d/%m/%Y %H:%M')),
        )


def request(url, payload=None, key=None, extra_headers=None, timeout=180):
    headers = {'Accept': 'application/json'}
    if key:
        headers['Authorization'] = 'Bearer ' + key
    if extra_headers:
        headers.update(extra_headers)
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def usage(reserve=False, provider='serpapi'):
    month = datetime.date.today().strftime('%Y-%m')
    cap = get_cap(provider)
    with LOCK, database() as c:
        if provider == 'serpapi':
            old = c.execute('SELECT used FROM quota WHERE month = ?', (month,)).fetchone()
            if old:
                c.execute('INSERT OR IGNORE INTO provider_quota VALUES (?, ?, ?)', ('serpapi', month, old[0]))
        c.execute('INSERT OR IGNORE INTO provider_quota VALUES (?, ?, 0)', (provider, month))
        used = c.execute(
            'SELECT used FROM provider_quota WHERE provider = ? AND month = ?', (provider, month)
        ).fetchone()[0]

        if reserve:
            if used >= cap:
                raise ValueError(f'Limite local de pesquisas atingido para {provider.upper()}.')
            c.execute(
                'UPDATE provider_quota SET used = used + 1 WHERE provider = ? AND month = ?', (provider, month)
            )
            used += 1

        serp_used = c.execute(
            'SELECT used FROM provider_quota WHERE provider = ? AND month = ?', ('serpapi', month)
        ).fetchone()
        serper_used = c.execute(
            'SELECT used FROM provider_quota WHERE provider = ? AND month = ?', ('serper', month)
        ).fetchone()

        return {
            'used': used,
            'limit': cap,
            'month': month,
            'serpapi': {
                'configured': bool(os.getenv('SERPAPI_KEY')),
                'used': serp_used[0] if serp_used else 0,
                'limit': get_cap('serpapi'),
            },
            'serper': {
                'configured': bool(os.getenv('SERPER_API_KEY')),
                'used': serper_used[0] if serper_used else 0,
                'limit': get_cap('serper'),
            },
            'search_configured': bool(os.getenv('SERPAPI_KEY') or os.getenv('SERPER_API_KEY')),
            'model': os.getenv('OLLAMA_MODEL', 'qwen2.5:3b'),
        }


def serp_provider(engine, q, start=0, local_type='search'):
    key = os.getenv('SERPAPI_KEY')
    if not key:
        raise ValueError('SERPAPI_KEY não configurada.')
    usage(True, 'serpapi')
    params = {'engine': engine, 'q': q, 'start': start, 'api_key': key, 'hl': 'pt-br', 'gl': 'br'}
    if engine == 'google_maps':
        params['type'] = local_type
    data = request('https://serpapi.com/search.json?' + urllib.parse.urlencode(params))
    if data.get('error'):
        raise ValueError('SerpApi retornou erro ou limite esgotado.')
    return data


def serper_provider(engine, q, start=0):
    key = os.getenv('SERPER_API_KEY')
    if not key:
        raise ValueError('SERPER_API_KEY não configurada.')
    usage(True, 'serper')
    page = (start // 10) + 1
    endpoint = 'https://google.serper.dev/places' if engine == 'google_maps' else 'https://google.serper.dev/search'
    data = request(
        endpoint,
        payload={'q': q, 'gl': 'br', 'hl': 'pt-br', 'page': page},
        extra_headers={'X-API-KEY': key},
    )
    if engine == 'google_maps':
        places = data.get('places', [])
        return {
            'local_results': [
                {
                    'title': p.get('title', ''),
                    'address': p.get('address', ''),
                    'phone': p.get('phoneNumber', ''),
                    'website': p.get('website', ''),
                    'type': p.get('category', ''),
                }
                for p in places
            ]
        }
    return {
        'organic_results': [
            {
                'title': o.get('title', ''),
                'link': o.get('link', ''),
                'snippet': o.get('snippet', ''),
            }
            for o in data.get('organic', [])
        ],
        'ads': [],
    }


def query_search_engine(engine, q, start=0):
    errors = []
    if os.getenv('SERPAPI_KEY'):
        try:
            return serp_provider(engine, q, start), 'SerpApi'
        except Exception as e:
            errors.append(f'SerpApi: {e}')

    if os.getenv('SERPER_API_KEY'):
        try:
            return serper_provider(engine, q, start), 'Serper.dev'
        except Exception as e:
            errors.append(f'Serper.dev: {e}')

    if not errors:
        raise ValueError('Nenhuma chave de pesquisa (SERPAPI_KEY ou SERPER_API_KEY) configurada na aba Integrações.')
    raise ValueError('Provedores indisponíveis ou no limite (' + ' | '.join(errors) + ').')


def domain(url):
    return (urllib.parse.urlparse(url).hostname or '').lower().removeprefix('www.')


BIO_DOMAINS = ('linktr.ee', 'beacons.ai', 'bio.link', 'lnk.bio', 'campsite.bio', 'milkshake.app', 'taplink.cc')


def is_bio_link(url):
    d = domain(url)
    return any(d == b or d.endswith('.' + b) for b in BIO_DOMAINS)


def third(url):
    d = domain(url)
    blocked = [
        'instagram.com',
        'facebook.com',
        'doctoralia.com.br',
        'wa.me',
        'whatsapp.com',
        'google.com',
        'google.com.br',
        *BIO_DOMAINS,
    ]
    return any(d == b or d.endswith('.' + b) for b in blocked)


def is_similar(a, b):
    a_clean = re.sub(r'\W+', ' ', a.lower()).strip()
    b_clean = re.sub(r'\W+', ' ', b.lower()).strip()
    if not a_clean or not b_clean:
        return False
    if a_clean == b_clean:
        return True
    return difflib.SequenceMatcher(None, a_clean, b_clean).ratio() >= 0.88


def build_persuasive_message(lead):
    name = lead.get('name', 'sua clínica')
    site = lead.get('site', '').strip()
    bio = lead.get('bio_link', '').strip()
    notes_all = (lead.get('notes', '') + ' ' + lead.get('source', '')).lower()
    uses_bio = bool(bio) or any(b in notes_all for b in ('linktr.ee', 'beacons', 'linktree', 'bio'))
    neg = lead.get('negative', '')

    if site:
        # Cenário 3: Já possui site próprio -> Foco em melhorias e perda de pacientes/clientes
        hook = 'notei alguns pontos técnicos na versão mobile que podem estar fazendo visitantes saírem antes de agendar'
        if 'lento' in neg.lower() or 'pagespeed mobile baixo' in neg.lower():
            hook = 'percebi que o carregamento no celular está lento, o que costuma fazer até 50% dos visitantes desistirem antes de abrir a página'
        elif 'whatsapp' in neg.lower():
            hook = 'vi que falta um botão direto de WhatsApp visível logo na abertura para converter quem acessa pelo celular'
        elif 'https' in neg.lower():
            hook = 'notei que o navegador exibe alerta de conexão não segura (sem HTTPS), o que tira credibilidade de novos clientes'
        return (
            f'Olá, equipe de {name}! Tudo bem? Visitei o site de vocês e {hook}. '
            f'Hoje a maioria dos clientes decide pelo celular em poucos segundos. '
            f'Posso te enviar um diagnóstico rápido e uma prévia de como deixar o site mais rápido e focado em agendamentos?'
        )

    if uses_bio:
        # Cenário 2: Usa Linktree / Beacons / Agregador -> Foco em profissionalismo, Google e autoridade
        return (
            f'Olá, {name}! Tudo bem? Vi o perfil profissional de vocês e notei que hoje vocês centralizam os contatos em um link de bio (tipo Linktree). '
            f'Embora ajude no Instagram, um agregador de links não aparece nas buscas do Google e limita a apresentação dos seus diferenciais. '
            f'Um site próprio passa muito mais autoridade e capta clientes que pesquisam na sua região todos os dias. Posso te mostrar um modelo pronto que criei para o seu segmento?'
        )

    # Cenário 1: Sem site identificado -> Foco em visibilidade no Google e credibilidade 24h
    return (
        f'Olá, {name}! Tudo bem? Encontrei o trabalho de vocês durante uma pesquisa na região e vi que ainda não possuem um site próprio no ar. '
        f'Hoje, antes de fechar um atendimento, a maioria dos clientes pesquisa no Google para sentir segurança — e quem não tem site acaba perdendo essas oportunidades para concorrentes. '
        f'Criei uma prévia visual de como ficaria um site profissional para vocês. Posso te enviar aqui sem compromisso?'
    )


def search(p):
    segment = str(p.get('segment', '')).strip()[:150]
    city = str(p.get('city', '')).strip()[:150]
    limit = max(1, min(100, int(p.get('limit', 30))))
    force = bool(p.get('force', False))
    verify_nominal = bool(p.get('verify_nominal', True))
    if not segment or not city:
        raise ValueError('Informe segmento e cidade.')

    source = p.get('source', 'Todas as fontes')
    kind = p.get('type', 'Todos')
    query_key = f'{segment.lower()}|{city.lower()}|{source.lower()}'

    if not force:
        history = get_search_history()
        recent = next((h for h in history if h['query_key'] == query_key), None)
        if recent:
            return {
                'cached_warning': True,
                'last_run': recent['created_at'],
                'last_count': recent['count'],
                'message': f"Você já realizou esta pesquisa em {recent['created_at']} ({recent['count']} resultados). Deseja consumir cota novamente?",
            }

    existing_leads = load_leads()
    rows = []
    seen_names = [x.get('name', '') for x in existing_leads]
    seen_phones = {re.sub(r'\D', '', x.get('phone', '')) for x in existing_leads if x.get('phone')}
    seen_sites = {domain(x.get('site', '')) for x in existing_leads if x.get('site')}
    seen_igs = {x.get('instagram', '').lower().rstrip('/') for x in existing_leads if x.get('instagram')}

    warnings = []
    used_providers = set()
    base = f'{segment} {city} Brasil'
    modes = ['Google Maps', 'Google patrocinados', 'Instagram público'] if source == 'Todas as fontes' else [source]
    exhausted = False

    for mode in modes:
        if exhausted:
            break
        for page in range(min(5, (limit + 9) // 10)):
            if len(rows) >= limit:
                break
            try:
                if mode == 'Google Maps':
                    data, prov = query_search_engine('google_maps', base, start=page * 20)
                    items = data.get('local_results', [])
                else:
                    q_str = f'site:instagram.com/ {base}' if mode == 'Instagram público' else base
                    data, prov = query_search_engine('google', q_str, start=page * 10)
                    items = data.get('ads' if mode == 'Google patrocinados' else 'organic_results', [])
                used_providers.add(prov)
            except Exception as e:
                warnings.append(str(e))
                exhausted = True
                break

            if not items:
                break

            for x in items:
                name = str(x.get('title', '')).strip()
                url = str(x.get('website') or (x.get('link') if mode != 'Google Maps' else '') or '')
                if not name:
                    continue
                if mode == 'Google patrocinados' and not url:
                    continue
                if mode == 'Instagram público' and (
                    domain(url) != 'instagram.com' or len(urllib.parse.urlparse(url).path.strip('/').split('/')) != 1
                ):
                    continue

                phone_raw = str(x.get('phone') or '')
                phone_digits = re.sub(r'\D', '', phone_raw)
                bio_url = url if url and is_bio_link(url) else ''
                site = url if url and not third(url) else ''
                ig = url if domain(url) == 'instagram.com' else ''

                if phone_digits and len(phone_digits) >= 10 and phone_digits in seen_phones:
                    continue
                if site and domain(site) in seen_sites:
                    continue
                if ig and ig.lower().rstrip('/') in seen_igs:
                    continue
                if any(is_similar(name, existing) for existing in seen_names):
                    continue

                seen_names.append(name)
                if phone_digits:
                    seen_phones.add(phone_digits)
                if site:
                    seen_sites.add(domain(site))
                if ig:
                    seen_igs.add(ig.lower().rstrip('/'))

                typ = 'Site com melhorias' if site else ('Sem site identificado' if bio_url else 'A verificar')
                if kind == 'Sem site identificado' and site:
                    continue
                if kind == 'Site com melhorias' and not site:
                    continue

                detail = str(x.get('snippet') or x.get('description') or x.get('type') or '')[:1500]
                lead = dict(
                    id=str(uuid.uuid4()),
                    name=name,
                    city=str(x.get('address') or city),
                    site=site,
                    bio_link=bio_url,
                    instagram=ig,
                    phone=phone_raw,
                    email='',
                    specialty=str(x.get('type') or segment),
                    source=f'{mode} ({prov}) | ' + (url or 'https://www.google.com/search?' + urllib.parse.urlencode({'q': name + ' ' + city})),
                    type=typ,
                    score=7 if bio_url else (5 if site else 3),
                    status='Novo',
                    permission='Não verificado',
                    details=detail,
                    positive='Presença encontrada em ' + mode,
                    negative='Usa apenas agregador de links (Linktree/Bio) sem site próprio.' if bio_url else 'Auditoria pendente; não há falha comprovada.',
                    proposal='Criar site institucional próprio com foco em Google e conversão via WhatsApp.' if not site else 'Avaliar apresentação dos serviços e caminho de agendamento.',
                    message='',
                    notes=f'Pesquisa {datetime.date.today().isoformat()}; '
                    + (f'Link de bio localizado ({bio_url}); rode a auditoria para extrair WhatsApp.' if bio_url else ('Site localizado; melhorias não auditadas.' if site else 'Site não informado nesta fonte.')),
                    commercial={},
                )
                lead['message'] = build_persuasive_message(lead)
                rows.append(lead)
                if len(rows) >= limit:
                    break

    if verify_nominal:
        for lead in rows:
            if lead['site']:
                continue
            try:
                q_nom = f"{lead['name']} {city} site {segment}"
                d, prov = query_search_engine('google', q_nom)
                used_providers.add(prov)
                results = d.get('organic_results', [])[:5]
                lead['notes'] += ' Busca nominal: ' + ' | '.join(str(x.get('link', '')) for x in results)
                if results and not any(x.get('link') and not third(x['link']) for x in results):
                    lead['type'] = 'Sem site identificado'
                    lead['score'] = max(lead['score'], 7)
                    if not lead.get('bio_link'):
                        lead['negative'] = 'Nenhum site próprio encontrado nos primeiros resultados do Google.'
                    lead['message'] = build_persuasive_message(lead)
            except Exception:
                warnings.append('Verificação nominal interrompida por limite de cota.')
                break

    if kind == 'Sem site identificado':
        rows = [x for x in rows if not x['site']]

    save_search_history(query_key, segment, city, source, len(rows))
    prov_label = ', '.join(sorted(used_providers)) if used_providers else 'Nenhum'
    warnings.append('Dica: Selecione os leads na Base e clique em "Auditar Selecionados" para extrair WhatsApp/E-mail de sites e Linktrees.')
    return {
        'leads': rows,
        'warnings': list(dict.fromkeys(warnings)),
        'usage': usage(),
        'message': f'{len(rows)} novos candidatos únicos encontrados (Provedor: {prov_label}).',
    }


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.title = False
        self.skip = 0
        self.text = []
        self.titles = []
        self.links = []
        self.desc = ''
        self.viewport = False
        self.h1 = 0

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag in ('script', 'style'):
            self.skip += 1
        if tag == 'title':
            self.title = True
        if tag == 'h1':
            self.h1 += 1
        if tag == 'a':
            self.links.append(d.get('href') or '')
        if tag == 'meta' and (d.get('name') or '').lower() == 'description':
            self.desc = d.get('content') or ''
        if tag == 'meta' and (d.get('name') or '').lower() == 'viewport':
            self.viewport = True

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.skip = max(0, self.skip - 1)
        if tag == 'title':
            self.title = False

    def handle_data(self, data):
        if not self.skip and data.strip():
            self.text.append(data.strip())
            if self.title:
                self.titles.append(data.strip())


def public_url(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ('http', 'https') or not u.hostname or u.username or u.password or u.port not in (None, 80, 443):
        raise ValueError('URL pública inválida')
    for item in socket.getaddrinfo(u.hostname, u.port or (443 if u.scheme == 'https' else 80), type=socket.SOCK_STREAM):
        if not ipaddress.ip_address(item[4][0]).is_global:
            raise ValueError('Endereço não público')
    return url


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, public_url(newurl))


def extract_contacts_from_page(links, visible_text):
    found_phone = ''
    found_email = ''
    found_ig = ''

    for href in links:
        h = href.strip()
        if not h:
            continue
        if ('wa.me/' in h or 'api.whatsapp.com/' in h) and not found_phone:
            m = re.search(r'(?:wa\.me/|phone=)(\d{10,13})', h)
            if m:
                found_phone = m.group(1)
        elif h.lower().startswith('tel:') and not found_phone:
            digits = re.sub(r'\D', '', h)
            if len(digits) >= 10:
                found_phone = digits
        elif h.lower().startswith('mailto:') and not found_email:
            email_clean = h[7:].split('?')[0].strip().lower()
            if '@' in email_clean:
                found_email = email_clean
        elif 'instagram.com/' in h.lower() and not found_ig:
            if '/p/' not in h.lower() and '/reel/' not in h.lower():
                found_ig = h.split('?')[0]

    if not found_email:
        em = re.search(r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}', visible_text)
        if em and not em.group(0).lower().endswith(('.png', '.jpg', '.webp', '.svg')):
            found_email = em.group(0).lower()

    if not found_phone:
        pm = re.search(r'(?:\+?55\s?)?\(?\d{2}\)?\s?9\d{4}[-.\s]?\d{4}', visible_text)
        if pm:
            found_phone = pm.group(0).strip()

    return found_phone, found_email, found_ig


def fetch_html_page(target_url):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), PublicRedirect())
    with opener.open(
        urllib.request.Request(
            public_url(target_url),
            headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LeadFinder/4.2'},
        ),
        timeout=15,
    ) as r:
        if 'html' not in r.headers.get('Content-Type', '').lower():
            raise ValueError('Página não HTML')
        raw = r.read(750000).decode(r.headers.get_content_charset() or 'utf-8', errors='replace')
        final = r.geturl()
    page = Page()
    page.feed(raw)
    return page, final


def fetch_pagespeed(url):
    try:
        api_url = (
            'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?'
            + urllib.parse.urlencode({'url': url, 'strategy': 'mobile', 'category': ['performance', 'seo']}, doseq=True)
        )
        data = request(api_url, timeout=25)
        cats = data.get('lighthouseResult', {}).get('categories', {})
        perf = cats.get('performance', {}).get('score')
        seo = cats.get('seo', {}).get('score')
        return {
            'performance': round(perf * 100) if perf is not None else None,
            'seo': round(seo * 100) if seo is not None else None,
        }
    except Exception:
        return None


def inspect_site(lead):
    pos = []
    neg = []
    evidence = ''
    url = lead.get('site', '').strip()
    bio_url = lead.get('bio_link', '').strip()

    # Tenta achar link de bio nas notas/fonte caso não esteja no campo dedicado
    if not bio_url:
        m_bio = re.search(r'https?://(?:www\.)?(?:linktr\.ee|beacons\.ai|bio\.link|lnk\.bio)/[^\s|"\']+', lead.get('notes', '') + ' ' + lead.get('source', ''))
        if m_bio:
            bio_url = m_bio.group(0)
            lead['bio_link'] = bio_url

    if lead.get('phone'):
        pos.append('Telefone já cadastrado na ficha.')
    if lead.get('source'):
        pos.append('Presença digital localizada na fonte informada.')

    # Caso 1: Não tem site próprio, mas tem Linktree / Bio -> Enriquecer contatos da bio
    if not url:
        if bio_url:
            neg.append(f'Usa apenas agregador de links ({bio_url}) em vez de site profissional próprio (não ranqueia no Google e passa menos autoridade).')
            try:
                page, _ = fetch_html_page(bio_url)
                evidence = ' '.join(page.text)[:1500]
                f_phone, f_email, f_ig = extract_contacts_from_page(page.links, evidence)
                if f_phone and not lead.get('phone'):
                    lead['phone'] = f_phone
                    pos.append(f'WhatsApp extraído automaticamente do Linktree/Bio: {f_phone}')
                if f_email and not lead.get('email'):
                    lead['email'] = f_email
                    pos.append(f'E-mail extraído da Bio: {f_email}')
                if f_ig and not lead.get('instagram'):
                    lead['instagram'] = f_ig
            except Exception:
                pass
            lead['type'] = 'Sem site identificado'
            lead['score'] = 9
        else:
            neg.append('Site próprio não identificado nos dados disponíveis; grande oportunidade de apresentar criação de site profissional.')
            lead['type'] = 'Sem site identificado'
            if not lead.get('score') or float(lead.get('score', 0)) < 8:
                lead['score'] = 8
    else:
        # Caso 2: Tem site próprio -> Enriquecer contatos do rodapé + Auditoria técnica + PageSpeed
        opportunity_points = 4
        try:
            page, final = fetch_html_page(url)
            evidence = ' '.join(page.text)[:1800]

            f_phone, f_email, f_ig = extract_contacts_from_page(page.links, evidence)
            if f_phone and not lead.get('phone'):
                lead['phone'] = f_phone
                pos.append(f'Telefone/WhatsApp extraído do site: {f_phone}')
            if f_email and not lead.get('email'):
                lead['email'] = f_email
                pos.append(f'E-mail extraído do site: {f_email}')
            if f_ig and not lead.get('instagram'):
                lead['instagram'] = f_ig
                pos.append(f'Instagram localizado no site: {f_ig}')

            if final.startswith('https:'):
                pos.append('Certificado HTTPS ativo.')
            else:
                neg.append('Site sem HTTPS ativo (conexão não segura).')
                opportunity_points += 2

            if page.titles:
                pos.append('Título HTML presente: ' + ' '.join(page.titles)[:150])
            else:
                neg.append('Título HTML não identificado; oportunidade de melhoria em SEO.')
                opportunity_points += 1

            if page.desc:
                pos.append('Meta descrição presente.')
            else:
                neg.append('Meta descrição ausente; prejudica cliques no Google.')
                opportunity_points += 1

            if not page.viewport:
                neg.append('Meta viewport ausente; possível falha de responsividade mobile.')
                opportunity_points += 2

            if not page.h1:
                neg.append('Tag H1 principal ausente no HTML.')
                opportunity_points += 1

            if any('wa.me/' in x or 'api.whatsapp.com/' in x for x in page.links):
                pos.append('Botão/link direto de WhatsApp encontrado.')
            elif not any(x.startswith('tel:') for x in page.links):
                neg.append('Sem botão de WhatsApp ou telefone clicável para conversão rápida.')
                opportunity_points += 1

            ps = fetch_pagespeed(final)
            if ps:
                if ps['performance'] is not None:
                    if ps['performance'] < 50:
                        neg.append(f"PageSpeed Mobile baixo: {ps['performance']}/100 (site lento no celular).")
                        opportunity_points += 2
                    elif ps['performance'] < 80:
                        neg.append(f"PageSpeed Mobile moderado: {ps['performance']}/100.")
                        opportunity_points += 1
                    else:
                        pos.append(f"Boa velocidade mobile no PageSpeed: {ps['performance']}/100.")
                if ps['seo'] is not None:
                    if ps['seo'] < 80:
                        neg.append(f"Nota de SEO técnico no PageSpeed: {ps['seo']}/100.")
                        opportunity_points += 1
                    else:
                        pos.append(f"Boa nota de SEO técnico: {ps['seo']}/100.")

            lead['type'] = 'Site com melhorias'
            lead['score'] = min(10, max(1, opportunity_points))
            if not neg:
                neg.append('Estrutura básica adequada. Avaliar design moderno, copywriting e conversão mobile.')
        except Exception:
            neg.append('Não foi possível ler a página inicial (timeout, bloqueio ou URL inválida). Verificar manualmente.')

    lead['positive'] = '\n'.join(pos) or 'Sem evidências suficientes.'
    lead['negative'] = '\n'.join(neg)
    lead['message'] = build_persuasive_message(lead)
    return evidence


def analyze(lead):
    evidence = inspect_site(lead)
    if os.getenv('USE_OLLAMA', '1') != '1':
        return lead
    prompt = (
        'Em português do Brasil, retorne JSON com as chaves "message" (até 75 palavras) e "proposal" (sugestão técnica objetiva de 1 frase). '
        'Escreva uma abordagem comercial chamativa, persuasiva e consultiva: '
        'se o lead NÃO tem site ou usa apenas Linktree/Bio, destaque a importância de ter um site próprio para aparecer no Google, passar autoridade e converter clientes 24h; '
        'se o lead JÁ tem site, destaque os pontos de melhoria encontrados no diagnóstico mobile/SEO e como otimizar a conversão. '
        'Peça permissão para enviar uma prévia visual sem compromisso. '
        'Dados: '
        + json.dumps(
            {k: lead.get(k, '') for k in ['name', 'type', 'site', 'bio_link', 'positive', 'negative', 'specialty']}, ensure_ascii=False
        )
        + ' Texto público da página: '
        + evidence[:1200]
    )
    try:
        with AI_LOCK:
            data = request(
                'http://127.0.0.1:11434/api/generate',
                {
                    'model': os.getenv('OLLAMA_MODEL', 'qwen2.5:3b'),
                    'prompt': prompt,
                    'stream': False,
                    'format': 'json',
                    'options': {'temperature': 0.3, 'num_predict': 240, 'num_ctx': 2048},
                },
            )
        result = json.loads(data['response'])
        if isinstance(result.get('message'), str) and result['message'].strip():
            lead['message'] = result['message'][:1000]
        if isinstance(result.get('proposal'), str) and result['proposal'].strip():
            lead['proposal'] = result['proposal'][:500]
    except Exception:
        lead['analysis_warning'] = 'IA local (Ollama) indisponível. Enriquecimento, PageSpeed e mensagem persuasiva aplicados.'
    return lead


STATIC_FILES = {
    '/': ('index.html', 'text/html; charset=utf-8'),
    '/style.css': ('style.css', 'text/css; charset=utf-8'),
    '/app.js': ('app.js', 'application/javascript; charset=utf-8'),
}


class Handler(BaseHTTPRequestHandler):
    def reply(self, obj, status=200):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path in STATIC_FILES:
            fname, ctype = STATIC_FILES[path]
            fpath = ROOT / fname
            if not fpath.exists():
                return self.reply({'error': f'Arquivo {fname} não encontrado'}, 404)
            b = fpath.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(b)))
            self.end_headers()
            self.wfile.write(b)
        elif path == '/api/leads':
            self.reply(load_leads())
        elif path == '/api/usage':
            self.reply(usage())
        elif path == '/api/history':
            self.reply(get_search_history())
        elif path == '/api/settings':
            s_key = os.getenv('SERPAPI_KEY', '')
            sp_key = os.getenv('SERPER_API_KEY', '')
            self.reply({
                'serpapi_masked': (s_key[:4] + '...' + s_key[-4:]) if len(s_key) > 8 else ('Configurada' if s_key else ''),
                'serper_masked': (sp_key[:4] + '...' + sp_key[-4:]) if len(sp_key) > 8 else ('Configurada' if sp_key else ''),
                'search_limit': get_cap('serpapi'),
                'serper_limit': get_cap('serper'),
                'ollama_model': os.getenv('OLLAMA_MODEL', 'qwen2.5:3b'),
            })
        else:
            self.reply({'error': 'Não encontrado'}, 404)

    def do_POST(self):
        if self.headers.get('Origin') not in (None, 'http://127.0.0.1:8765', 'http://localhost:8765'):
            return self.reply({'error': 'Origem não permitida'}, 403)
        try:
            n = int(self.headers.get('Content-Length', '0'))
            if n < 1 or n > 10_000_000:
                raise ValueError('Requisição inválida')
            p = json.loads(self.rfile.read(n))
            if self.path == '/api/leads/upsert':
                upsert_lead(p)
                self.reply({'ok': True})
            elif self.path == '/api/leads/bulk':
                count = bulk_upsert_leads(p)
                self.reply({'ok': True, 'count': count})
            elif self.path == '/api/search':
                self.reply(search(p))
            elif self.path == '/api/analyze':
                self.reply(analyze(p))
            elif self.path == '/api/settings':
                updates = {}
                if p.get('serpapi_key'):
                    updates['SERPAPI_KEY'] = str(p['serpapi_key']).strip()
                if p.get('serper_key'):
                    updates['SERPER_API_KEY'] = str(p['serper_key']).strip()
                if p.get('search_limit') is not None:
                    updates['SEARCH_LIMIT'] = max(1, min(1000, int(p['search_limit'])))
                if p.get('serper_limit') is not None:
                    updates['SERPER_LIMIT'] = max(1, min(5000, int(p['serper_limit'])))
                if p.get('ollama_model'):
                    updates['OLLAMA_MODEL'] = str(p['ollama_model']).strip()
                save_env_vars(updates)
                self.reply({'ok': True, 'usage': usage()})
            else:
                self.reply({'error': 'Não encontrado'}, 404)
        except ValueError as e:
            self.reply({'error': str(e)}, 400)
        except urllib.error.HTTPError as e:
            self.reply({'error': f'API externa retornou HTTP {e.code}. Confira chave e cota.'}, 502)
        except Exception:
            self.reply({'error': 'Falha no servidor ou na conexão externa.'}, 500)

    def do_DELETE(self):
        if self.headers.get('Origin') not in (None, 'http://127.0.0.1:8765', 'http://localhost:8765'):
            return self.reply({'error': 'Origem não permitida'}, 403)
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith('/api/leads/'):
            lead_id = urllib.parse.unquote(parsed.path.removeprefix('/api/leads/'))
            try:
                delete_lead(lead_id)
                self.reply({'ok': True})
            except ValueError as e:
                self.reply({'error': str(e)}, 400)
        else:
            self.reply({'error': 'Não encontrado'}, 404)


if __name__ == '__main__':
    print('LeadFinder V4.2 rodando em: http://127.0.0.1:8765')
    ThreadingHTTPServer(('127.0.0.1', 8765), Handler).serve_forever()