import { readProductFavorites, saveProductFavorites } from '@/services/product-favorites';
import { Ionicons } from '@/components/ui/icon';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StoredImage } from '@/components/stored-image';
import { fileSource } from '@/services/file-storage';
import { ListingRow, ListingViewButton, StickyBarList, useListingGrid, type ListingView } from '@/components/listing-layout';
import { chunkRows } from '@/services/list-rows';
import { ChipRow, FilterButton, HeaderIconButton, ListHeader, SearchField, StickyBar } from '@/components/screen-heading';
import { catalogFilterChips, filterButtonLabels } from '@/services/list-header';
import { ProductThumbnail } from '@/components/product-photo';
import { placeFirst, productInitials, readCatalogView, saveCatalogView, stockBadge } from '@/services/catalog-view';
import { receiveAddedProduct } from '@/services/new-product';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ActivityIndicator, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ActionButton, AppScreen, appColors, formatUnitLabel } from '@/components/invento-ui';
import { isAluminiumSection, type AluminiumFinishRecord } from '@invento/shared';
import { inSubcategory, subcategoriesOf } from '@/services/subcategories';
import { ALL_ALUMINIUM, aluminiumGroup, categoryFinishes, foldsAluminium, listedProducts, sectionsCategory } from '@/services/catalog-aluminium';
import { appSession, fetchFinishes, fetchInventory, fetchProducts, fetchSales, type InventoryRecord, type ProductRecord, type SaleRecord } from '@/services/api';
import { formatMoney, formatQuantity, formatStock, plural } from '@/services/format';

type StockFilter = 'all' | 'low' | 'out';
type ProductSection = 'frequent' | 'recent' | 'favorites';

const sectionLabels: Record<ProductSection, string> = {
  frequent: 'Frequently used',
  recent: 'Recent',
  favorites: 'Favorites',
};

export default function ProductsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [listingView, setListingView] = useState<ListingView>('list');
  const isGrid = listingView === 'grid';
  const [added, setAdded] = useState<{ id: string; notice: string } | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [everyProduct, setProducts] = useState<ProductRecord[]>([]);
  const products = useMemo(() => listedProducts(everyProduct), [everyProduct]);
  const [inventory, setInventory] = useState<Record<string, InventoryRecord>>({});
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [favorites, setFavorites] = useState<Record<string, boolean>>({});
  const [section, setSection] = useState<ProductSection>('frequent');
  const [category, setCategory] = useState('All');
  const [finishes, setFinishes] = useState<AluminiumFinishRecord[]>([]);
  const [finishId, setFinishId] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [unitFilter, setUnitFilter] = useState('All');
  const [showFilters, setShowFilters] = useState(false);
  const [sortByPrice, setSortByPrice] = useState(false);
  const [loading, setLoading] = useState(true);
  // After the first load, coming back to the tab refreshes the list without the spinner.
  const loadedStatus = useRef<string | null>(null);
  const [error, setError] = useState('');
  const [salesError, setSalesError] = useState('');
  const openFilters = () => { Keyboard.dismiss(); setShowFilters(true); };
  const resetFilters = () => { setCategory('All'); setStockFilter('all'); setUnitFilter('All'); setFinishId(''); setSubcategory(''); setStatus('ACTIVE'); setSortByPrice(false); setSection('frequent'); };

  useEffect(() => {
    const session = appSession.current;
    if (session) void readCatalogView(session).then(setListingView).catch(() => undefined);
  }, []);
  const changeView = (view: ListingView) => {
    setListingView(view);
    const session = appSession.current;
    if (session) void saveCatalogView(session, view).catch(() => undefined);
  };

  // A product created from the catalog comes back here: say so, and show it first with nothing hiding it.
  useFocusEffect(
    useCallback(() => {
      const product = receiveAddedProduct();
      if (product) {
        setAdded({ id: product.id, notice: product.notice });
        setSearch(''); setCategory('All'); setStockFilter('all'); setUnitFilter('All'); setFinishId(''); setSubcategory(''); setStatus('ACTIVE'); setSortByPrice(false); setSection('frequent');
      }
      return () => setAdded(null);
    }, []),
  );

  useFocusEffect(
    useCallback(() => {
      const session = appSession.current;
      let active = true;
      if (!session) {
        setProducts([]);
        setInventory({});
        setError('Sign in to view products for your business.');
        setLoading(false);
        return () => { active = false; };
      }

      void readProductFavorites(session).then((value) => { if (active) setFavorites(value); }).catch(() => { if (active) setError('Could not load favorites.'); });
      if (loadedStatus.current !== status) setLoading(true);
      setError('');
      Promise.all([fetchProducts(session, { status }), fetchInventory(session)])
        .then(([productData, inventoryData]) => {
          if (!active) return;
          loadedStatus.current = status;
          setProducts(productData);
          setInventory(inventoryData.reduce<Record<string, InventoryRecord>>((balances, item) => {
            balances[item.productId] = item;
            return balances;
          }, {}));
          setCategory((current) => current !== 'All' && !productData.some((item) => item.category?.trim() === current) ? 'All' : current);
          setUnitFilter((current) => current !== 'All' && !productData.some((item) => item.unit === current) ? 'All' : current);
        })
        .catch((loadError: unknown) => {
          if (!active) return;
          loadedStatus.current = null;
          setProducts([]);
          setInventory({});
          setError(loadError instanceof Error ? loadError.message : 'Could not load products.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });

      // Only for the finish filter; the catalog still shows without it.
      void fetchFinishes(session).then((value) => { if (active) setFinishes(value); }).catch(() => undefined);

      void fetchSales(session)
        .then((saleData) => { if (active) { setSales(saleData); setSalesError(''); } })
        .catch((salesLoadError: unknown) => {
          if (active) setSalesError(salesLoadError instanceof Error ? salesLoadError.message : 'Could not load product activity.');
        });

      return () => { active = false; };
    }, [status]),
  );

  const categories = useMemo(
    () => ['All', ...[...new Set(products.map((item) => item.category?.trim()).filter((value): value is string => Boolean(value)))].sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }))],
    [products],
  );
  const usedFinishes = finishes.filter((finish) => products.some((product) => product.finishId === finish.id));
  // A finish no longer in the list stops filtering.
  // The second row of chips follows the chosen category: only the finishes its products use.
  const subFinishes = categoryFinishes(category, products, usedFinishes);
  // "All aluminium" is how the Aluminium row opens when the sections are not filed under one category.
  const allAluminium = category === 'All' && finishId === ALL_ALUMINIUM && usedFinishes.length > 0;
  const activeFinish = allAluminium || subFinishes.some((finish) => finish.id === finishId) ? finishId : '';
  const chooseCategory = (value: string) => { setCategory(value); setFinishId(''); setSubcategory(''); };
  // Other categories offer their own kinds instead: Glass › One way, Hardware › Screws.
  const subcategories = useMemo(() => (subFinishes.length ? [] : subcategoriesOf(products, category)), [subFinishes.length, products, category]);
  const activeSubcategory = subcategories.some((name) => name === subcategory) ? subcategory : '';
  const aluminiumCategory = sectionsCategory(products);
  // Sections show as one "Aluminium" row until it is opened, or a search or filter asks for them.
  const folded = foldsAluminium({ search, finish: activeFinish, category, stock: stockFilter, unit: unitFilter, favoritesOnly: section === 'favorites' });
  const aluminium = useMemo(() => (folded && !loading && !error ? aluminiumGroup(everyProduct, inventory, finishes) : null), [folded, loading, error, everyProduct, inventory, finishes]);
  const salesFrequency = useMemo(() => {
    const counts: Record<string, number> = {};
    sales.forEach((sale) => sale.items.forEach((item) => {
      for (const id of [item.productId, ...(item.sections ?? []).map((row) => row.productId)]) counts[id] = (counts[id] ?? 0) + 1;
    }));
    return counts;
  }, [sales]);
  const units = useMemo(
    () => ['All', ...new Set(products.map((product) => product.unit))],
    [products],
  );

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    const result = products.filter((item) => {
      const matchesSearch = !query ||
        item.name.toLowerCase().includes(query) ||
        item.sku.toLowerCase().includes(query) ||
        item.barcode?.toLowerCase().includes(query) ||
        item.category?.toLowerCase().includes(query) ||
        item.subcategory?.toLowerCase().includes(query);
      const quantity = Number(inventory[item.id]?.quantity ?? 0);
      const lowStock = quantity < Number(item.minimumStock);
      const matchesStock = stockFilter === 'all' ||
        (stockFilter === 'low' && lowStock && quantity > 0) ||
        (stockFilter === 'out' && quantity <= 0);
      return matchesSearch && (category === 'All' || item.category?.trim() === category) &&
        (unitFilter === 'All' || item.unit === unitFilter) && matchesStock &&
        inSubcategory(item, activeSubcategory) &&
        (activeFinish === ALL_ALUMINIUM ? !!item.finishId : !activeFinish || item.finishId === activeFinish) && !(folded && item.finishId) &&
        (section !== 'favorites' || favorites[item.id]);
    });

    return placeFirst(result.sort((left, right) => {
      if (sortByPrice) return Number(left.sellingPrice) - Number(right.sellingPrice);
      if (section === 'frequent') return (salesFrequency[right.id] ?? 0) - (salesFrequency[left.id] ?? 0) || left.name.localeCompare(right.name);
      if (section === 'recent') return right.updatedAt.localeCompare(left.updatedAt);
      return left.name.localeCompare(right.name);
    }), added?.id ?? null);
  }, [activeFinish, activeSubcategory, folded, added, category, favorites, inventory, products, salesFrequency, search, section, sortByPrice, stockFilter, unitFilter]);

  const lowStockCount = products.filter((product) => {
    const quantity = Number(inventory[product.id]?.quantity ?? 0);
    return quantity > 0 && quantity < Number(product.minimumStock);
  }).length;

  const sheetChips = catalogFilterChips({ stock: stockFilter, unit: unitFilter, unitLabel: unitFilter === 'All' ? unitFilter : formatUnitLabel(unitFilter), status });
  const clearSheetFilter = (key: string) => {
    if (key === 'stock') setStockFilter('all');
    else if (key === 'unit') setUnitFilter('All');
    else if (key === 'status') setStatus('ACTIVE');
  };
  const filterCount = Number(category !== 'All') + Number(stockFilter !== 'all') + Number(unitFilter !== 'All') + Number(status !== 'ACTIVE') + Number(!!activeFinish) + Number(!!activeSubcategory);

  const grid = useListingGrid(listingView, 2);
  const rows = useMemo(() => (!loading && !error ? chunkRows(filteredProducts, grid.columns) : []), [loading, error, filteredProducts, grid.columns]);
  const renderProduct = (product: ProductRecord) => {
          const quantity = Number(inventory[product.id]?.quantity ?? 0);
          const low = quantity < Number(product.minimumStock);
          // Never stocked (no opening stock yet) reads differently from sold out: the fix is on the product's page.
          const notSetUp = !loading && !inventory[product.id];
          const out = quantity <= 0;
          // A section has no price of its own: it is sold at the rate of its finish.
          const rate = isAluminiumSection(product) ? finishes.find((entry) => entry.id === product.finishId)?.sellingRate : undefined;
          const price = formatMoney(Number(rate ?? product.sellingPrice));
          const priceUnit = formatUnitLabel(rate === undefined ? product.unit : 'KG');
          const isAdded = product.id === added?.id;
          const open = () => router.push(`/product/${product.id}`);
          const favoriteButton = (
            <Pressable
              accessibilityLabel={favorites[product.id] ? `Remove ${product.name} from favorites` : `Add ${product.name} to favorites`}
              onPress={() => {
                const session = appSession.current;
                if (!session) return;
                const next = { ...favorites, [product.id]: !favorites[product.id] };
                setFavorites(next);
                void saveProductFavorites(session, next).catch(() => setError('Could not save favorites. Please try again.'));
              }}
              style={[styles.favoriteButton, isGrid && styles.tileFavorite]}>
              <Text style={[styles.favoriteText, favorites[product.id] && styles.favoriteSelected]}>{favorites[product.id] ? '♥' : '♡'}</Text>
            </Pressable>
          );
          if (isGrid) {
            const badge = stockBadge(quantity, Number(product.minimumStock));
            return (
              <View key={product.id} style={[styles.tile, isAdded && styles.addedCard]}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${product.name}, ${price} per ${priceUnit}, ${badge.label}`} onPress={open}>
                  <View style={styles.tilePhoto}>
                    {product.imageThumbnail ? <StoredImage accessibilityLabel={product.name} source={fileSource(product.imageThumbnail)} style={styles.tileImage} resizeMode="cover" /> : <Text style={styles.tileInitials}>{productInitials(product.name)}</Text>}
                    {isAdded ? <Text style={styles.newTag}>New</Text> : null}
                  </View>
                  <View style={styles.tileBody}>
                    <Text numberOfLines={2} style={styles.tileName}>{product.name}</Text>
                    <Text numberOfLines={1} style={styles.tilePrice}>{price}<Text style={styles.tileUnit}> / {priceUnit}</Text></Text>
                    <View style={styles.tileStock}>
                      <Text numberOfLines={1} style={[styles.badge, styles[`badge_${badge.tone}`]]}>{badge.label}</Text>
                      {quantity > 0 ? <Text numberOfLines={1} style={styles.tileQuantity}>{formatStock(quantity, product)}</Text> : null}
                    </View>
                  </View>
                </Pressable>
                {favoriteButton}
              </View>
            );
          }
          return (
            <View key={product.id} style={[styles.productCard, isAdded && styles.addedCard]}>
              <View style={styles.cardTop}>
                <Pressable style={styles.productMain} onPress={open}>
                  <View style={styles.productIcon}>{product.imageThumbnail ? <ProductThumbnail uri={product.imageThumbnail} size={44} /> : <Text style={styles.productIconText}>◇</Text>}</View>
                  <View style={styles.productTitleWrap}>
                    <Text numberOfLines={1} style={styles.productName}>{product.name}</Text>
                    <Text numberOfLines={1} style={styles.productMeta}>{isAdded ? 'New · ' : ''}{product.category || 'Uncategorized'}{product.subcategory ? ` › ${product.subcategory}` : ''} · {product.sku}</Text>
                  </View>
                </Pressable>
                {favoriteButton}
              </View>
              <Pressable onPress={open}>
                <View style={styles.productFacts}>
                  <View style={styles.stockFact}>
                    <Text style={[styles.stockValue, (out || notSetUp) ? styles.stockOut : low && styles.stockLow]}>{formatStock(quantity, product)}</Text>
                    <Text style={[styles.factLabel, (out || notSetUp) ? styles.factOut : low && styles.factLow]}>{notSetUp ? 'No opening stock' : out ? 'Out of stock' : low ? 'Below minimum' : 'Available'}</Text>
                  </View>
                  <View style={styles.priceFact}>
                    <Text style={styles.factLabel}>SELL / {priceUnit}</Text>
                    <Text style={styles.sellValue}>{price}</Text>
                  </View>
                </View>
              </Pressable>
            </View>
          );
  };

  return (
    <AppScreen>
      <StickyBarList
        header={<ListHeader title="Catalog" actions={<>
          <ListingViewButton value={listingView} onChange={changeView} gridName="tile" />
          <HeaderIconButton permission="products.create" variant="primary" icon="add" text="Add" label="Add product" onPress={() => router.push('/product/new')} />
        </>} />}
        bar={<StickyBar>
          <SearchField accessibilityLabel="Search products" value={search} onChangeText={setSearch} placeholder="Name, SKU or barcode" trailing={<FilterButton text={filterButtonLabels(filterCount).text} accessibilityLabel={`Filters and sorting${filterCount ? `, ${filterCount} active filters` : ''}`} active={filterCount > 0} onPress={openFilters} />} />
          {categories.length > 1 || sheetChips.length ? <ChipRow label={categories.length > 1 ? 'Categories' : 'Filters that are on'} options={categories.length > 1 ? categories.map((value) => ({ key: value, label: value, accessibilityLabel: `Category: ${value}`, selected: category === value, onPress: () => chooseCategory(value) })) : []} clearable={sheetChips} onClear={clearSheetFilter} /> : null}
          {allAluminium ? <ChipRow label="Aluminium" options={[{ key: 'all', label: 'All products', selected: false, onPress: () => setFinishId('') }, { key: 'aluminium', label: 'All aluminium', accessibilityLabel: 'All aluminium sections', selected: true, onPress: () => undefined }]} /> : null}
          {subFinishes.length ? <ChipRow label={`${category} finishes`} options={[{ id: '', name: `All ${category}` }, ...subFinishes].map((finish) => ({ key: finish.id || 'all', label: finish.name, accessibilityLabel: finish.id ? `Finish: ${finish.name}` : `All ${category}`, selected: activeFinish === finish.id, onPress: () => setFinishId(finish.id) }))} /> : null}
          {subcategories.length ? <ChipRow label={`Kinds of ${category}`} options={['', ...subcategories].map((name) => ({ key: name || 'all', label: name || `All ${category}`, accessibilityLabel: name ? `Subcategory: ${name}` : `All ${category}`, selected: activeSubcategory === name, onPress: () => setSubcategory(name) }))} /> : null}
          <View style={styles.resultsBar}>
            <Text style={styles.resultCount}>{loading ? 'Loading products…' : `${plural(filteredProducts.length, 'product')}${aluminium ? ` + ${plural(aluminium.sections, 'aluminium section')}` : ''}${categories.length > 1 ? ` · ${plural(categories.length - 1, 'category', 'categories')}` : ''}`}{status === 'INACTIVE' ? ' · Inactive' : ''}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Change product grouping and sort" onPress={openFilters} style={styles.browseButton}><Text style={styles.linkText}>{sortByPrice ? 'Price ↑' : section === 'frequent' ? 'Frequent' : sectionLabels[section]}</Text><Ionicons name="chevron-down" size={14} color="#176B50" /></Pressable>
          </View>
        </StickyBar>}
        top={added || loading || error || salesError || aluminium || filteredProducts.length === 0 ? <View>
          {added ? (
            <View accessibilityRole="alert" style={styles.addedNotice}>
              <Ionicons name="checkmark-circle" size={20} color="#0F766E" />
              <Text style={styles.addedNoticeText}>{added.notice}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Dismiss notice" onPress={() => setAdded(null)} style={styles.clearButton}><Ionicons name="close" size={18} color="#0F766E" /></Pressable>
            </View>
          ) : null}
          {loading ? <ActivityIndicator color={appColors.primary} style={styles.stateMessage} /> : null}
          {!loading && error ? <Text style={styles.errorMessage}>{error}</Text> : null}
          {salesError ? <Text style={styles.activityMessage}>{salesError}</Text> : null}
          {aluminium ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Aluminium, ${plural(aluminium.sections, 'section')}, ${formatQuantity(aluminium.kg, 'KG')} in stock. Show the sections`} onPress={() => (aluminiumCategory && categories.includes(aluminiumCategory) ? chooseCategory(aluminiumCategory) : setFinishId(ALL_ALUMINIUM))} style={styles.productCard}>
              <View style={styles.cardTop}>
                <View style={styles.productMain}>
                  <View style={styles.productIcon}><Ionicons name="layers-outline" size={22} color="#176B50" /></View>
                  <View style={styles.productTitleWrap}>
                    <Text numberOfLines={1} style={styles.productName}>Aluminium</Text>
                    <Text numberOfLines={1} style={styles.productMeta}>{plural(aluminium.sections, 'section')}{aluminium.finishes.length ? ` · ${aluminium.finishes.join(', ')}` : ''}</Text>
                  </View>
                </View>
                <Ionicons name="chevron-forward" size={20} color="#176B50" />
              </View>
              <View style={styles.productFacts}>
                <View style={styles.stockFact}>
                  <Text style={styles.stockValue}>{formatQuantity(aluminium.kg, 'KG')}</Text>
                  <Text style={styles.factLabel}>In stock, all finishes</Text>
                </View>
                <View style={styles.priceFact}><Text style={styles.linkText}>Show sections</Text></View>
              </View>
            </Pressable>
          ) : null}
          {!loading && !error && filteredProducts.length === 0 && !aluminium ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyTitle}>{section === 'favorites' && !search ? 'No favorites yet' : search || filterCount ? 'No matching products' : 'No products here yet'}</Text>
              <Text style={styles.emptyCopy}>
                {search || filterCount ? 'Try another search or clear your filters.' : section === 'favorites' ? 'Tap the heart on a product to save it here.' : 'Add products to your catalog to start managing stock.'}
              </Text>
              {filterCount ? <ActionButton title="Clear filters" variant="secondary" onPress={resetFilters} /> : null}
              {!search && !filterCount && section !== 'favorites' ? <ActionButton permission="products.create" title="Add product" onPress={() => router.push('/product/new')} /> : null}
            </View>
          ) : null}
        </View> : null}
        onContentWidth={grid.onContentWidth}
        data={rows}
        // The column count is in the key so switching list/tile view rebuilds the rows cleanly.
        keyExtractor={(row) => `${grid.columns}:${row.map((product) => product.id).join('|')}`}
        initialNumToRender={8}
        renderItem={(row) => <ListingRow cardWidth={grid.cardWidth}>{row.map(renderProduct)}</ListingRow>}
      />
      <Modal visible={showFilters} transparent statusBarTranslucent animationType="slide" onRequestClose={() => setShowFilters(false)}>
        <View style={[styles.sheetBackdrop, { paddingTop: insets.top + 12 }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss filters" style={StyleSheet.absoluteFill} onPress={() => setShowFilters(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}><Text style={styles.sheetTitle}>Filters & sorting</Text><Pressable accessibilityRole="button" accessibilityLabel="Close filters" onPress={() => setShowFilters(false)} style={styles.viewButton}><Ionicons name="close" size={22} color="#24332A" /></Pressable></View>
            <ScrollView style={styles.sheetScroll} keyboardShouldPersistTaps="handled">
          <View style={styles.filtersPanel}>
            <View style={styles.filterRow}>
              <Text style={styles.filterLabel}>Refine products</Text>
              <Pressable accessibilityRole="button" onPress={resetFilters}><Text style={styles.linkText}>Reset all</Text></Pressable>
            </View>
            <Text style={styles.filterLabel}>Browse</Text>
            <View style={styles.filterChoices}>{(Object.keys(sectionLabels) as ProductSection[]).map((value) => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: section === value }} onPress={() => { setSection(value); setSortByPrice(false); }} style={[styles.filterChoice, section === value && styles.filterChoiceSelected]}><Text style={[styles.filterChoiceText, section === value && styles.filterChoiceTextSelected]}>{sectionLabels[value]}</Text></Pressable>)}</View>
            <Text style={styles.filterLabel}>Sort</Text>
            <View style={styles.filterChoices}>{[false, true].map((value) => <Pressable key={String(value)} accessibilityRole="button" accessibilityState={{ selected: sortByPrice === value }} onPress={() => setSortByPrice(value)} style={[styles.filterChoice, sortByPrice === value && styles.filterChoiceSelected]}><Text style={[styles.filterChoiceText, sortByPrice === value && styles.filterChoiceTextSelected]}>{value ? 'Price: low to high' : 'Default order'}</Text></Pressable>)}</View>
            <Text style={styles.filterLabel}>Stock status</Text>
            <View style={styles.filterChoices}>
              {([
                ['all', 'All stock'],
                ['low', `Low (${lowStockCount})`],
                ['out', 'Out of stock'],
              ] as [StockFilter, string][]).map(([value, label]) => (
                <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: stockFilter === value }} onPress={() => setStockFilter(value)} style={[styles.filterChoice, stockFilter === value && styles.filterChoiceSelected]}>
                  <Text style={[styles.filterChoiceText, stockFilter === value && styles.filterChoiceTextSelected]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.filterLabel}>Unit</Text>
            <View style={styles.filterChoices}>
              {units.map((value) => (
                <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: unitFilter === value }} onPress={() => setUnitFilter(value)} style={[styles.filterChoice, unitFilter === value && styles.filterChoiceSelected]}>
                  <Text style={[styles.filterChoiceText, unitFilter === value && styles.filterChoiceTextSelected]}>{value === 'All' ? value : formatUnitLabel(value)}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.filterRow}>
              <Text style={styles.filterLabel}>Catalog status</Text>
              <View style={styles.statusToggle}>
                {(['ACTIVE', 'INACTIVE'] as const).map((value) => (
                  <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: status === value }} onPress={() => setStatus(value)} style={[styles.statusOption, status === value && styles.statusOptionSelected]}>
                    <Text style={[styles.statusText, status === value && styles.statusTextSelected]}>{value === 'ACTIVE' ? 'Active' : 'Inactive'}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </View>

            </ScrollView>
            <View style={[styles.sheetFooter, { paddingBottom: Math.max(12, insets.bottom) }]}><ActionButton fullWidth title={`Show ${plural(filteredProducts.length, 'product')}`} onPress={() => setShowFilters(false)} /></View>
          </View>
        </View>
      </Modal>
    </AppScreen>
  );
}


const styles = StyleSheet.create({
  clearButton: { minWidth: 32, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  resultsBar: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, marginBottom: -6 },
  resultCount: { flex: 1, minWidth: 0, fontSize: 12, color: '#737B77' },
  browseButton: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, marginVertical: -6, flexShrink: 1 },
  viewButton: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20,31,25,0.4)' },
  sheet: { maxHeight: '90%', width: '100%', maxWidth: 680, alignSelf: 'center', backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderColor: '#E0E7E1' },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: '#24332A' },
  sheetFooter: { padding: 12, borderTopWidth: 1, borderColor: '#E0E7E1' },
  tile: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 14, marginBottom: 12, overflow: 'hidden' },
  tilePhoto: { width: '100%', aspectRatio: 1, backgroundColor: '#E8F2EC', alignItems: 'center', justifyContent: 'center' },
  tileImage: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  tileInitials: { color: '#176B50', fontSize: 34, fontWeight: '800', letterSpacing: 1 },
  tileBody: { paddingHorizontal: 10, paddingTop: 8, paddingBottom: 10, gap: 4 },
  tileName: { color: '#1E2D24', fontSize: 14, lineHeight: 18, fontWeight: '800', minHeight: 36 },
  tilePrice: { color: '#176B50', fontSize: 15, fontWeight: '800' },
  tileUnit: { color: '#737B77', fontSize: 11, fontWeight: '600' },
  tileStock: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  tileQuantity: { flexShrink: 1, color: '#58665E', fontSize: 11, fontWeight: '600' },
  tileFavorite: { position: 'absolute', top: 6, right: 6, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.92)' },
  badge: { flexShrink: 0, overflow: 'hidden', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3, fontSize: 10, fontWeight: '800' },
  badge_available: { color: '#0F6B4C', backgroundColor: '#E2F3EA' },
  badge_low: { color: '#96621B', backgroundColor: '#FBF0DC' },
  badge_out: { color: '#A74737', backgroundColor: '#F6E9E6' },
  newTag: { position: 'absolute', top: 8, left: 8, overflow: 'hidden', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3, backgroundColor: '#176B50', color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  addedCard: { borderColor: '#1F9D68', borderWidth: 2 },
  addedNotice: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#E9F9F1', borderRadius: 12, paddingLeft: 12, marginBottom: 10 },
  addedNoticeText: { flex: 1, color: '#0F766E', fontSize: 13, lineHeight: 19, paddingVertical: 10 },

  filtersPanel: { padding: 16, gap: 8 },
  filterLabel: { color: '#6A766F', fontSize: 11, fontWeight: '700' },
  filterChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8, marginBottom: 12 },
  filterChoice: { maxWidth: '100%', minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: '#DDE4DE', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  filterChoiceSelected: { backgroundColor: '#E8F2EC', borderColor: '#9ABCA8' },
  filterChoiceText: { color: '#58665E', fontSize: 11, fontWeight: '600' },
  filterChoiceTextSelected: { color: '#07543F' },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center' },
  statusToggle: { flexDirection: 'row', padding: 3, borderRadius: 10, backgroundColor: '#F1F4F1' },
  statusOption: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 9, paddingVertical: 7, borderRadius: 8 },
  statusOptionSelected: { backgroundColor: '#FFFFFF' },
  statusText: { color: '#68746E', fontSize: 10, fontWeight: '600' },
  statusTextSelected: { color: '#17241E' },
  linkText: { color: '#176B50', fontSize: 12, fontWeight: '700' },
  stateMessage: { marginVertical: 22 },
  errorMessage: { color: '#A74737', padding: 12, backgroundColor: '#F6E9E6', borderRadius: 12 },
  activityMessage: { color: '#96621B', fontSize: 11, marginBottom: 8 },
  emptyState: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E2E8E3', alignItems: 'center', padding: 24, gap: 9 },
  emptyTitle: { color: '#1B2921', fontSize: 17, fontWeight: '800' },
  emptyCopy: { color: '#748078', fontSize: 13, lineHeight: 19, textAlign: 'center', marginBottom: 6 },
  productCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 18, padding: 14, marginBottom: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'center' },
  productMain: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  productIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: '#F1F4F1', alignItems: 'center', justifyContent: 'center' },
  productIconText: { color: '#52665A', fontSize: 24 },
  productTitleWrap: { flex: 1, minWidth: 0, marginLeft: 11 },
  productName: { color: '#1E2D24', fontSize: 15, fontWeight: '800' },
  productMeta: { color: '#758078', fontSize: 11, marginTop: 4 },
  favoriteButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  favoriteText: { color: '#8B9890', fontSize: 22 },
  favoriteSelected: { color: '#B5534A' },
  productFacts: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 15, paddingTop: 0, borderTopWidth: 0 },
  stockFact: { flex: 1.1, minWidth: 0 },
  priceFact: { flex: 1, minWidth: 0 },
  stockValue: { color: '#176B50', fontSize: 13, fontWeight: '800' },
  stockLow: { color: '#A15C07' },
  stockOut: { color: '#B42318' },
  factLow: { color: '#A15C07' },
  factOut: { color: '#B42318' },
  factLabel: { color: '#849088', fontSize: 9, fontWeight: '700', marginBottom: 5 },
  sellValue: { color: '#176B50', fontSize: 13, fontWeight: '800' },
});
