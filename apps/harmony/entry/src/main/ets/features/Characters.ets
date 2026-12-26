import { Book } from '../data/Models'
import { folio } from '../data/Folio'
import { Chooser, FeatureBar, confirmRemoval } from './FeatureUI'
import { CardFields, Edge, Graph, LinkFields, NewCard, Person, Quote, QuoteFields,
  CharacterMap, aliases, cacheNotebook, characterMap, quoteFrom, quoteLocation, recallNotebook, safeView,
  shownRelations } from './Notebook'
import { RelationshipMap } from './RelationshipMap'

@Component
export struct Characters {
  @Require @Prop book: Book
  @Prop chapterIndex: number = -1
  @Prop paragraphIndex: number = 0
  @Prop text: string = ''
  onClose: () => void = () => {}
  @State private graph: Graph | null = null
  @State private selected: Person | null = null
  @State private others: Person[] = []
  @State private other: number = 0
  @State private label: string = ''
  @State private nameText: string = ''
  @State private aliasesText: string = ''
  @State private note: string = ''
  @State private quote: string = ''
  @State private editing: boolean = false
  @State private busy: boolean = false
  @State private offline: boolean = false
  @State private error: string = ''
  @State private wide: boolean = false
  @State private showMap: boolean = true
  @State private relatedOnly: boolean = false
  @State private chart: CharacterMap | null = null
  @State private edges: Edge[] = []
  private viewport: number = 288
  private closed: boolean = false

  aboutToAppear(): void {
    this.closed = false
    this.showMap = !this.text
    this.quote = this.text.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '')
    this.request()
  }

  aboutToDisappear(): void {
    this.closed = true
  }

  private select(person: Person | null): void {
    this.selected = person
    this.nameText = person?.name ?? (this.quote.length <= 20 ? this.quote : '')
    this.aliasesText = person?.aliases.join('、') ?? ''
    this.note = person?.note ?? ''
    this.label = ''
    this.other = 0
    this.others = (this.graph?.characters ?? []).filter((item: Person) => item.id !== person?.id)
    this.editing = false
    if (!person) this.relatedOnly = false
    this.rebuild()
  }

  private rebuild(): void {
    if (!this.graph) return
    const selected = this.selected?.id ?? ''
    this.chart = characterMap(this.graph, selected, this.relatedOnly, this.viewport)
    this.edges = shownRelations(this.graph, selected, this.relatedOnly)
  }

  private resize(width: number): void {
    const viewport = Math.floor(width) - 32
    if (viewport <= 0 || viewport === this.viewport) return
    this.viewport = viewport
    this.wide = width >= 680
    this.rebuild()
  }

  private restore(key: string): void {
    const progress = this.book.readingProgress
    const chapter = this.chapterIndex >= 0 ? this.chapterIndex : (progress?.chapterIndex ?? -1)
    const paragraph = this.chapterIndex >= 0 ? this.paragraphIndex : (progress?.paragraphIndex ?? 0)
    try {
      const full = chapter >= 0 && (progress?.chapterIndex ?? -1) > chapter
      const saved = recallNotebook(folio.read(key), this.book.id, chapter, paragraph, full)
      if (saved) {
        this.graph = saved
        this.select(saved.characters[0] ?? null)
        this.offline = true
      }
    } catch {
      // A missing or corrupt cache must not reveal a later chapter.
    }
  }

  private async request(suffix: string = '', method: string = 'GET', body?: Object): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = ''
    const key = 'notebook:' + this.book.id + ':' + this.book.contentSha256
    const query = this.chapterIndex < 0 ? '' :
      '?chapterIndex=' + this.chapterIndex + '&paragraphIndex=' + this.paragraphIndex
    try {
      const path = '/api/books/' + encodeURIComponent(this.book.id) + '/characters' + suffix + query
      const graph = await folio.request<Graph>(path, method, body)
      if (this.closed) return
      if (!safeView(graph, this.book.id, this.chapterIndex, this.paragraphIndex, false)) {
        this.error = '人物范围与当前进度不符，请稍后重试'
        this.graph = null
        return
      }
      this.offline = false
      this.graph = graph
      if (method === 'POST' && !suffix) {
        this.select(graph.characters.find((item: Person) => item.name === this.nameText.trim()) ?? null)
      } else if (method === 'GET' && this.text.length) {
        this.select(null)
      } else {
        this.select(graph.characters.find((item: Person) => item.id === this.selected?.id) ?? graph.characters[0] ?? null)
      }
      if (method !== 'GET') {
        this.getUIContext().getPromptAction().showToast({ message: method === 'DELETE' ? '已删除' : '已保存' })
      }
      try {
        // Drop older snapshots on mutation so deleted notes cannot reappear offline.
        const raw = method === 'GET' ? folio.read(key) : ''
        if (!folio.write(key, cacheNotebook(raw, graph))) this.error = '人物已同步，本机缓存未更新'
      } catch {
        this.error = '人物已同步，本机缓存未更新'
      }
    } catch (e) {
      if (this.closed) return
      if (method === 'GET' && !this.graph) this.restore(key)
      this.error = this.offline ? '当前显示此进度的离线记录，联网后可编辑' : (e as Error).message
    } finally {
      if (!this.closed) this.busy = false
    }
  }

  private save(quoteOnly: boolean): void {
    const person = this.selected
    try {
      if (quoteOnly && person) {
        const payload: QuoteFields = { chapterIndex: this.chapterIndex, paragraphIndex: this.paragraphIndex,
          excerpt: quoteFrom(this.text, this.quote) }
        this.request('/' + encodeURIComponent(person.id) + '/excerpts', 'POST', payload)
        return
      }
      const fields: CardFields = {
        name: this.nameText.trim(), note: this.note.trim(), aliases: aliases(this.aliasesText)
      }
      if (!fields.name || fields.name.length > 40) throw new Error('请填写 1 至 40 个字符的人物名')
      if (fields.aliases.length > 8) throw new Error('最多可填写 8 个别名')
      if (person) {
        this.request('/' + encodeURIComponent(person.id), 'PATCH', fields)
      } else {
        const card: NewCard = {
          name: fields.name, note: fields.note, aliases: fields.aliases,
          chapterIndex: this.chapterIndex, paragraphIndex: this.paragraphIndex, excerpt: quoteFrom(this.text, this.quote)
        }
        this.request('', 'POST', card)
      }
    } catch (e) {
      this.error = (e as Error).message
    }
  }

  private link(person: Person): void {
    if (!this.label.trim() || !this.others[this.other]) return
    const body: LinkFields = { fromId: person.id, toId: this.others[this.other].id, label: this.label.trim() }
    this.request('/relations', 'POST', body)
  }

  @Builder
  private personChip(name: string, person: Person | null) {
    Button(name).fontSize(14).height(38).constraintSize({ maxWidth: 180 })
      .fontColor(this.selected?.id === person?.id ? $r('app.color.on_accent') : $r('app.color.accent'))
      .backgroundColor(this.selected?.id === person?.id ? $r('app.color.accent') : $r('app.color.soft'))
      .onClick(() => this.select(person))
  }

  @Builder
  private people() {
    Scroll() {
      Row({ space: 8 }) {
        if (this.text && !this.offline) {
          this.personChip('新建人物', null)
        }
        ForEach(this.graph?.characters ?? [], (person: Person) => {
          if (!this.relatedOnly || this.chart?.nodes.some((node) => node.id === person.id)) {
            this.personChip(person.name, person)
          }
        })
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
  }

  @Builder
  private browser() {
    Row({ space: 8 }) {
      Row({ space: 2 }) {
        ForEach(['关系图', '人物'], (title: string, index: number) => {
          Button(title).fontSize(14).height(36).borderRadius(11).padding({ left: 13, right: 13 })
            .fontColor(this.showMap === (index === 0) ? $r('app.color.accent') : $r('app.color.muted'))
            .backgroundColor(this.showMap === (index === 0) ? $r('app.color.card') : Color.Transparent)
            .accessibilitySelected(this.showMap === (index === 0))
            .onClick(() => { this.showMap = index === 0 })
        })
      }.padding(3).backgroundColor($r('app.color.soft')).borderRadius(14)
      Blank()
      if (this.selected) {
        Button(this.relatedOnly ? '查看全部' : '只看关联').fontSize(14).height(38)
          .padding({ left: 10, right: 10 }).borderRadius(12)
          .backgroundColor(this.relatedOnly ? $r('app.color.accent') : $r('app.color.card'))
          .fontColor(this.relatedOnly ? $r('app.color.on_accent') : $r('app.color.accent'))
          .onClick(() => {
            this.relatedOnly = !this.relatedOnly
            this.rebuild()
          })
      }
    }.width('100%')
    if (this.showMap && this.chart) {
      RelationshipMap({ chart: this.chart, onChoose: (id: string) => {
        this.select(this.graph?.characters.find((p: Person) => p.id === id) ?? null)
      } })
      if (this.text && !this.offline) {
        this.personChip('新建人物', null)
      }
    } else {
      this.people()
    }
  }

  @Builder
  private editor() {
    Column({ space: 10 }) {
      TextInput({ text: this.nameText, placeholder: '人物名' }).fontSize(15).maxLength(40)
        .fontColor($r('app.color.ink')).backgroundColor($r('app.color.canvas')).onChange((v: string) => this.nameText = v)
      TextInput({ text: this.aliasesText, placeholder: '别名，用顿号分隔（可选）' }).fontSize(15)
        .fontColor($r('app.color.ink')).backgroundColor($r('app.color.canvas')).onChange((v: string) => this.aliasesText = v)
      TextArea({ text: this.note, placeholder: '人物笔记（可选）' }).height(72).fontSize(15).maxLength(240)
        .fontColor($r('app.color.ink')).backgroundColor($r('app.color.canvas')).onChange((v: string) => this.note = v)
      Row({ space: 8 }) {
        if (this.selected) {
          Button('取消').fontSize(14).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
            .onClick(() => this.select(this.selected))
        }
        Button(this.selected ? '保存修改' : '新建并保存摘录').fontSize(14)
          .backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
          .onClick(() => this.save(false))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private removeButton(path: string, prompt: string) {
    Button('删除').fontSize(13).height(34).fontColor($r('app.color.danger')).backgroundColor(Color.Transparent)
      .onClick(() => confirmRemoval(this.getUIContext(), prompt, () => this.request(path, 'DELETE')))
  }

  @Builder
  private profile(person: Person) {
    Row() {
      Text(person.name).layoutWeight(1).fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      if (!this.offline) {
        Button('编辑').fontSize(14).height(34).fontColor($r('app.color.accent')).backgroundColor($r('app.color.soft'))
          .onClick(() => this.editing = true)
        this.removeButton('/' + encodeURIComponent(person.id), '将删除「' + person.name + '」及其全部摘录和关系，无法恢复。')
      }
    }.width('100%')
    if (person.aliases.length) {
      Text(person.aliases.join('、')).fontSize(14).fontColor($r('app.color.muted'))
    }
    Text('首次划线  ·  ' + quoteLocation(this.graph, person.excerpts[0]))
      .fontSize(13).fontColor($r('app.color.accent'))
    if (person.note) {
      Text(person.note).fontSize(15).lineHeight(23).fontColor($r('app.color.ink'))
    }
    ForEach(person.excerpts, (item: Quote) => {
      Divider().color($r('app.color.line'))
      Text(item.text).fontFamily('serif').fontSize(16).lineHeight(25).fontColor($r('app.color.ink'))
      Row() {
        Text(quoteLocation(this.graph, item))
          .fontSize(13).layoutWeight(1).fontColor($r('app.color.muted'))
        if (!this.offline) {
          this.removeButton('/' + encodeURIComponent(person.id) + '/excerpts/' + encodeURIComponent(item.id),
            '将删除这条摘录。若是此人物最后一条摘录，人物卡及关系也会删除。')
        }
      }.width('100%')
    })
  }

  @Builder
  private card() {
    Column({ space: 12 }) {
      if (this.text && !this.editing && !this.offline) {
        Text('摘录当前段落').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        Text('可缩短为想留下的一句话，需保留原文中的连续片段，最多 200 字。')
          .fontSize(13).lineHeight(20).fontColor($r('app.color.muted'))
        TextArea({ text: this.quote, placeholder: '保留原文中的连续片段' }).fontSize(16).height(112)
          .maxLength(200).fontColor($r('app.color.ink')).backgroundColor($r('app.color.canvas'))
          .onChange((v: string) => this.quote = v)
        if (this.selected) {
          Button('添加到此人物').fontSize(14).fontColor($r('app.color.on_accent')).backgroundColor($r('app.color.accent'))
            .onClick(() => this.save(true))
        }
      }
      if (this.selected && !this.editing) {
        ForEach([this.selected], (person: Person) => {
          this.profile(person)
        })
      } else if (!this.offline && (this.editing || this.text)) {
        this.editor()
      } else {
        Text('在正文里长按一段原文，摘录一句话来创建人物卡。').fontSize(15).lineHeight(23).fontColor($r('app.color.muted'))
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
  }

  @Builder
  private links() {
    Column({ space: 12 }) {
      Text(this.relatedOnly ? '与「' + this.selected?.name + '」有关' : '人物关系').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
      if (this.selected && this.others.length && !this.offline) {
        Text('将「' + this.selected.name + '」与下方人物关联').fontSize(14).fontColor($r('app.color.muted'))
        Chooser({ options: this.others.map((person: Person) => person.name), index: this.other,
          onPick: (index: number) => this.other = index })
        Row({ space: 8 }) {
          TextInput({ text: this.label, placeholder: '关系，如同窗' }).layoutWeight(1).fontSize(14).maxLength(40)
            .fontColor($r('app.color.ink')).backgroundColor($r('app.color.canvas'))
            .onChange((v: string) => this.label = v)
          Button('关联').fontSize(14).enabled(this.label.trim().length > 0)
            .backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
            .onClick(() => {
              if (this.selected) this.link(this.selected)
            })
        }.width('100%')
      }
      if (!this.edges.length) {
        Text('选中一位人物后，可与其他人物建立关系。').fontSize(14).lineHeight(22).fontColor($r('app.color.muted'))
      }
      ForEach(this.edges, (link: Edge) => {
        Divider().color($r('app.color.line'))
        Row({ space: 6 }) {
          Text(link.fromName).fontSize(15).layoutWeight(1).fontColor($r('app.color.accent'))
            .onClick(() => this.select(this.graph?.characters.find((p: Person) => p.id === link.fromId) ?? null))
          Text(link.label).constraintSize({ maxWidth: '38%' }).fontSize(13).fontColor($r('app.color.muted'))
          Text(link.toName).fontSize(15).layoutWeight(1).textAlign(TextAlign.End).fontColor($r('app.color.accent'))
            .onClick(() => this.select(this.graph?.characters.find((p: Person) => p.id === link.toId) ?? null))
        }.width('100%')
        Row() {
          Text(link.note).fontSize(13).fontColor($r('app.color.muted')).layoutWeight(1)
          if (!this.offline) {
            this.removeButton('/relations/' + encodeURIComponent(link.id), '将删除这条人物关系。')
          }
        }.width('100%')
      })
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.card'))
  }

  build() {
    Column() {
      FeatureBar({ title: '人物卡片', onClose: this.onClose })
      if (this.error) {
        Row({ space: 8 }) {
          Text(this.error).fontColor($r('app.color.danger')).fontSize(14).layoutWeight(1)
          Button('刷新').fontSize(14).backgroundColor($r('app.color.soft')).fontColor($r('app.color.accent'))
            .onClick(() => this.request())
        }.width('100%').padding({ left: 16, right: 16 })
      }
      if (this.busy) {
        LoadingProgress().width(26).height(26).color($r('app.color.accent'))
      }
      Scroll() {
        Column({ space: 12 }) {
          Text(this.book.title).fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink')).maxLines(2)
          if (this.graph && this.graph.view) {
            Text('范围到第 ' + (this.graph.view.chapterIndex + 1) + ' 章' + (this.graph.view.fullChapter ? '末尾' :
              '第 ' + (this.graph.view.paragraphIndex + 1) + ' 段')).fontSize(14).fontColor($r('app.color.muted'))
            if (this.graph.characters.length) {
              this.browser()
            }
            GridRow({ columns: this.wide ? 2 : 1, gutter: 14 }) {
              GridCol() {
                this.card()
              }
              GridCol() {
                this.links()
              }
            }
          } else if (this.graph) {
            Text('先读过一段再长按正文，人物会随阅读进度出现。').fontSize(15).fontColor($r('app.color.muted'))
          }
        }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({ maxWidth: 960 })
          .padding(16).enabled(!this.busy).onAreaChange((_, area: Area) => this.resize(Number(area.width)))
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.canvas'))
  }
}
