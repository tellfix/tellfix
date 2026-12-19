<?php
/**
 * What the settings page stores from what it is sent.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

final class SettingsTest extends TestCase {

	public function test_a_new_site_has_no_key_and_does_not_identify(): void {
		$settings = \Tellfix_Settings::get();
		$this->assertSame( '', $settings['project_key'] );
		$this->assertFalse( \Tellfix_Settings::has_key( $settings ) );
		$this->assertFalse( $settings['identify'] );
		$this->assertSame( 'everyone', $settings['audience'] );
		$this->assertTrue( $settings['front_end'] );
		$this->assertFalse( $settings['admin_area'] );
	}

	public function test_a_stored_value_that_is_not_an_array_reads_as_the_defaults(): void {
		$this->option = 'garbage';
		$this->assertSame( \Tellfix_Settings::defaults(), \Tellfix_Settings::get() );
	}

	public function test_keeps_a_project_key_trimmed(): void {
		$this->save( array( 'project_key' => "  pk_Ab9_-x \n" ) );
		$this->assertSame( 'pk_Ab9_-x', $this->option['project_key'] );
		$this->assertTrue( \Tellfix_Settings::has_key( \Tellfix_Settings::get() ) );
		$this->assertSame( array(), $this->errors );
	}

	/**
	 * @dataProvider not_keys
	 */
	public function test_refuses_what_is_not_a_key_and_keeps_the_saved_one( string $input ): void {
		$this->save( array( 'project_key' => 'pk_saved' ) );
		$this->save( array( 'project_key' => $input ) );
		$this->assertSame( 'pk_saved', $this->option['project_key'] );
		$this->assertCount( 1, $this->errors );
		$this->assertSame( 'tellfix_settings', $this->errors[0][0] );
	}

	/** @return array<string, array{string}> */
	public function not_keys(): array {
		return array(
			'no prefix'      => array( 'abc123' ),
			'secret prefix'  => array( 'sk_abc123' ),
			'prefix only'    => array( 'pk_' ),
			'a quote'        => array( 'pk_abc"><script>' ),
			'a space inside' => array( 'pk_abc def' ),
		);
	}

	public function test_an_empty_key_clears_it(): void {
		$this->save( array( 'project_key' => 'pk_saved' ) );
		$this->save( array( 'project_key' => '' ) );
		$this->assertSame( '', $this->option['project_key'] );
		$this->assertSame( array(), $this->errors );
	}

	public function test_choices_outside_their_sets_fall_back_to_the_defaults(): void {
		$this->save(
			array(
				'position' => 'middle',
				'theme'    => 'neon',
				'button'   => array( 'own' ),
				'audience' => 'admins',
			)
		);
		$this->assertSame( 'bottom-right', $this->option['position'] );
		$this->assertSame( 'dark', $this->option['theme'] );
		$this->assertSame( 'floating', $this->option['button'] );
		$this->assertSame( 'everyone', $this->option['audience'] );
	}

	public function test_keeps_choices_inside_their_sets(): void {
		$this->save(
			array(
				'position' => 'top-left',
				'theme'    => 'system',
				'button'   => 'own',
				'audience' => 'roles',
			)
		);
		$this->assertSame( 'top-left', $this->option['position'] );
		$this->assertSame( 'system', $this->option['theme'] );
		$this->assertSame( 'own', $this->option['button'] );
		$this->assertSame( 'roles', $this->option['audience'] );
	}

	public function test_an_unticked_box_is_off(): void {
		$this->save( array() );
		$this->assertFalse( $this->option['feature_requests'] );
		$this->assertFalse( $this->option['identify'] );
		$this->assertFalse( $this->option['front_end'] );
		$this->assertFalse( $this->option['admin_area'] );

		$this->save(
			array(
				'feature_requests' => '1',
				'identify'         => '1',
				'front_end'        => '1',
				'admin_area'       => '1',
			)
		);
		$this->assertTrue( $this->option['feature_requests'] );
		$this->assertTrue( $this->option['identify'] );
	}

	public function test_keeps_only_roles_the_site_has(): void {
		$this->save( array( 'roles' => array( 'editor', 'pirate', 'administrator' ) ) );
		$this->assertSame( array( 'editor', 'administrator' ), $this->option['roles'] );
	}

	public function test_keeps_a_backslash_in_the_button_selector(): void {
		// options.php unslashes the form before sanitize() sees it.
		$this->save( array( 'mount' => '#report\\:bug' ) );
		$this->assertSame( '#report\\:bug', $this->option['mount'] );
	}

	public function test_strips_tags_from_the_button_selector(): void {
		$this->save( array( 'mount' => '#report<script>x</script>' ) );
		$this->assertSame( '#reportx', $this->option['mount'] );
	}

	public function test_reads_the_exclude_list_one_entry_a_line(): void {
		$this->save( array( 'exclude' => "42\r\n /checkout?step=2 \n\nnot-a-path\n0\n/members/*\n/%C3%BCber\n42\n007" ) );
		$this->assertSame( array( '42', '/checkout', '/members/*', '/über', '7' ), $this->option['exclude'] );
	}

	public function test_sanitising_what_it_stored_changes_nothing(): void {
		$this->save(
			array(
				'project_key'      => 'pk_live',
				'position'         => 'top-right',
				'button'           => 'own',
				'mount'            => '.report',
				'feature_requests' => '1',
				'identify'         => '1',
				'audience'         => 'roles',
				'roles'            => array( 'editor' ),
				'front_end'        => '1',
				'exclude'          => "12\n/shop/*",
			)
		);
		$once = $this->option;
		$this->save( $once );
		$this->assertSame( $once, $this->option );
	}
}
